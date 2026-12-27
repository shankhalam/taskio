/* ==========================================================================
   Taskio — core/qr.js
   Dependency-free QR Code (Model 2) encoder.

   Supports byte mode for versions 1–10 (up to 271 bytes at level L) with all
   four error-correction levels and automatic mask selection. Everything is
   computed locally; no image or network service is involved.
   ========================================================================== */

const ECC_LEVELS = {
  L: { bits: 1, name: 'L', label: 'Low (7%)' },
  M: { bits: 0, name: 'M', label: 'Medium (15%)' },
  Q: { bits: 3, name: 'Q', label: 'Quartile (25%)' },
  H: { bits: 2, name: 'H', label: 'High (30%)' },
};

// RS blocks from ISO/IEC 18004, versions 1–10. Each group is [blocks, total, data].
const RS_BLOCKS = {
  1: { L: [[1, 26, 19]], M: [[1, 26, 16]], Q: [[1, 26, 13]], H: [[1, 26, 9]] },
  2: { L: [[1, 44, 34]], M: [[1, 44, 28]], Q: [[1, 44, 22]], H: [[1, 44, 16]] },
  3: { L: [[1, 70, 55]], M: [[1, 70, 44]], Q: [[2, 35, 17]], H: [[2, 35, 13]] },
  4: { L: [[1, 100, 80]], M: [[2, 50, 32]], Q: [[2, 50, 24]], H: [[4, 25, 9]] },
  5: { L: [[1, 134, 108]], M: [[2, 67, 43]], Q: [[2, 33, 15], [2, 34, 16]], H: [[2, 33, 11], [2, 34, 12]] },
  6: { L: [[2, 86, 68]], M: [[4, 43, 27]], Q: [[4, 43, 19]], H: [[4, 43, 15]] },
  7: { L: [[2, 98, 78]], M: [[4, 49, 31]], Q: [[2, 32, 14], [4, 33, 15]], H: [[4, 39, 13], [1, 40, 14]] },
  8: { L: [[2, 121, 97]], M: [[2, 60, 38], [2, 61, 39]], Q: [[4, 40, 18], [2, 41, 19]], H: [[4, 40, 14], [2, 41, 15]] },
  9: { L: [[2, 146, 116]], M: [[3, 58, 36], [2, 59, 37]], Q: [[4, 36, 16], [4, 37, 17]], H: [[4, 36, 12], [4, 37, 13]] },
  10: { L: [[2, 86, 68], [2, 87, 69]], M: [[4, 69, 43], [1, 70, 44]], Q: [[6, 43, 19], [2, 44, 20]], H: [[6, 43, 15], [2, 44, 16]] },
};

const ALIGN_POSITIONS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };

function dataCapacity(version, ecc) {
  return RS_BLOCKS[version][ecc].reduce((sum, [blocks, , data]) => sum + blocks * data, 0);
}

function pickVersion(byteLength, ecc) {
  for (let version = 1; version <= 10; version += 1) {
    const headerBits = 4 + (version <= 9 ? 8 : 16);
    const neededBits = headerBits + byteLength * 8;
    if (neededBits <= dataCapacity(version, ecc) * 8) return version;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Galois field / Reed–Solomon                                                 */
/* -------------------------------------------------------------------------- */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (!a || !b) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, degree) {
  const gen = rsGenerator(degree);
  const result = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < degree; i += 1) result[i] ^= gfMul(gen[i + 1], factor);
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Bit stream & codewords                                                      */
/* -------------------------------------------------------------------------- */

function buildCodewords(bytes, version, ecc) {
  const groups = RS_BLOCKS[version][ecc];
  const totalData = groups.reduce((sum, [blocks, , data]) => sum + blocks * data, 0);
  const bits = [];
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  pushBits(0b0100, 4); // byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) pushBits(byte, 8);
  const capacityBits = totalData * 8;
  pushBits(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  let pad = 0xec;
  while (data.length < totalData) {
    data.push(pad);
    pad = pad === 0xec ? 0x11 : 0xec;
  }

  const blocks = [];
  let offset = 0;
  for (const [count, total, dataCount] of groups) {
    const eccCount = total - dataCount;
    for (let i = 0; i < count; i += 1) {
      const block = data.slice(offset, offset + dataCount);
      offset += dataCount;
      blocks.push({ data: block, ecc: rsRemainder(block, eccCount) });
    }
  }

  const maxData = Math.max(...blocks.map((block) => block.data.length));
  const maxEcc = Math.max(...blocks.map((block) => block.ecc.length));
  const out = [];
  for (let i = 0; i < maxData; i += 1) {
    blocks.forEach((block) => { if (i < block.data.length) out.push(block.data[i]); });
  }
  for (let i = 0; i < maxEcc; i += 1) {
    blocks.forEach((block) => { if (i < block.ecc.length) out.push(block.ecc[i]); });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Matrix construction                                                         */
/* -------------------------------------------------------------------------- */

function bchFormat(value) {
  let d = value << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if (d & (1 << (i + 10))) d ^= 0x537 << i;
  }
  return ((value << 10) | d) ^ 0x5412;
}

function bchVersion(version) {
  let d = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if (d & (1 << (i + 12))) d ^= 0x1f25 << i;
  }
  return (version << 12) | d;
}

function maskBit(pattern, r, c) {
  switch (pattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function baseMatrix(version, eccBits) {
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const setFinder = (row, col) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const dark = (r >= 0 && r <= 6 && (c === 0 || c === 6))
          || (c >= 0 && c <= 6 && (r === 0 || r === 6))
          || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        modules[rr][cc] = dark;
      }
    }
  };
  setFinder(0, 0);
  setFinder(size - 7, 0);
  setFinder(0, size - 7);

  const positions = ALIGN_POSITIONS[version];
  for (const row of positions) {
    for (const col of positions) {
      if (modules[row][col] !== null) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          modules[row + r][col + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    if (modules[i][6] === null) modules[i][6] = i % 2 === 0;
    if (modules[6][i] === null) modules[6][i] = i % 2 === 0;
  }

  // Reserve format information areas.
  for (let i = 0; i < 9; i += 1) {
    if (modules[8][i] === null || i !== 6) modules[8][i] = false;
    if (modules[i][8] === null || i !== 6) modules[i][8] = false;
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8][size - 1 - i] = false;
    modules[size - 1 - i][8] = false;
  }
  modules[size - 8][8] = true; // dark module

  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const r = Math.floor(i / 3);
      const c = (i % 3) + size - 11;
      modules[r][c] = false;
      modules[c][r] = false;
    }
  }
  return { modules, size };
}

function placeFormat(modules, size, eccBits, mask) {
  const bits = bchFormat((eccBits << 3) | mask);
  for (let i = 0; i < 15; i += 1) {
    const mod = ((bits >> i) & 1) === 1;
    if (i < 6) modules[i][8] = mod;
    else if (i < 8) modules[i + 1][8] = mod;
    else modules[size - 15 + i][8] = mod;
  }
  for (let i = 0; i < 15; i += 1) {
    const mod = ((bits >> i) & 1) === 1;
    if (i < 8) modules[8][size - i - 1] = mod;
    else if (i < 9) modules[8][15 - i - 1 + 1] = mod;
    else modules[8][15 - i - 1] = mod;
  }
  modules[size - 8][8] = true;
}

function placeVersion(modules, size, version) {
  if (version < 7) return;
  const bits = bchVersion(version);
  for (let i = 0; i < 18; i += 1) {
    const mod = ((bits >> i) & 1) === 1;
    modules[Math.floor(i / 3)][(i % 3) + size - 11] = mod;
    modules[(i % 3) + size - 11][Math.floor(i / 3)] = mod;
  }
}

function placeData(modules, size, codewords, remainderBits, mask) {
  let bitIndex = 0;
  const totalBits = codewords.length * 8 + remainderBits;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let c = 0; c < 2; c += 1) {
        const cc = col - c;
        if (modules[row][cc] !== null) continue;
        let bit = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >> 3] || 0;
          bit = ((byte >> (7 - (bitIndex & 7))) & 1) === 1;
        }
        if (maskBit(mask, row, cc)) bit = !bit;
        modules[row][cc] = bit;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
}

function penalty(modules) {
  const n = modules.length;
  let score = 0;
  const runScore = (line) => {
    let run = 1;
    for (let i = 1; i < line.length; i += 1) {
      if (line[i] === line[i - 1]) {
        run += 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  };
  for (let r = 0; r < n; r += 1) runScore(modules[r]);
  for (let c = 0; c < n; c += 1) {
    const col = [];
    for (let r = 0; r < n; r += 1) col.push(modules[r][c]);
    runScore(col);
  }
  const finderA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const finderB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (line, start, pattern) => pattern.every((v, i) => (line[start + i] ? 1 : 0) === v);
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c <= n - 11; c += 1) {
      if (matches(modules[r], c, finderA) || matches(modules[r], c, finderB)) score += 40;
    }
  }
  for (let c = 0; c < n; c += 1) {
    for (let r = 0; r <= n - 11; r += 1) {
      const line = [];
      for (let i = 0; i < 11; i += 1) line.push(modules[r + i][c]);
      if (matches(line, 0, finderA) || matches(line, 0, finderB)) score += 40;
    }
  }
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) score += 3;
    }
  }
  let dark = 0;
  for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (modules[r][c]) dark += 1;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/**
 * Encode text as a QR matrix.
 * @param {string} text
 * @param {{ ecc?: 'L'|'M'|'Q'|'H' }} options
 * @returns {{ version:number, ecc:string, size:number, mask:number, modules:boolean[][] }}
 */
export function encodeQR(text, { ecc = 'M' } = {}) {
  const level = ECC_LEVELS[ecc] ? ecc : 'M';
  const bytes = Array.from(new TextEncoder().encode(String(text ?? '')));
  if (!bytes.length) bytes.push(0x20);
  const version = pickVersion(bytes.length, level);
  if (!version) {
    throw new Error('This text is too long for the built-in QR encoder (max 271 bytes at level L).');
  }
  const codewords = buildCodewords(bytes, version, level);
  const size = 17 + 4 * version;
  const eccBits = ECC_LEVELS[level].bits;

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const { modules } = baseMatrix(version, eccBits);
    placeFormat(modules, size, eccBits, mask);
    placeVersion(modules, size, version);
    placeData(modules, size, codewords, REMAINDER_BITS[version], mask);
    const score = penalty(modules);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = modules;
    }
  }
  return { version, ecc: level, size, mask: bestMask, modules: bestModules, bytes: bytes.length };
}

/** Render a QR matrix to a standalone SVG string. */
export function qrToSvg(text, {
  ecc = 'M', size = 320, margin = 4, dark = '#111827', light = '#ffffff',
} = {}) {
  const qr = encodeQR(text, { ecc });
  const total = qr.size + margin * 2;
  let path = '';
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.modules[r][c]) path += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="QR code" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}

export const QR_ECC_LEVELS = Object.values(ECC_LEVELS);
export const QR_MAX_BYTES = 271;
