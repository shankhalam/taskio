/* ==========================================================================
   Taskio — core/barcode.js
   Dependency-free 1D barcode encoder and SVG renderer.

   Supported formats:
     • CODE128 (Code Set B — full printable ASCII)
     • CODE39
     • EAN-13
     • EAN-8
     • UPC-A

   All encoding happens locally. Values are validated and checksums are
   calculated (or verified) so a barcode can be scanned reliably.
   ========================================================================== */

import { escapeHtml } from './utils.js';

/* -------------------------------------------------------------------------- */
/* Code 128                                                                    */
/* -------------------------------------------------------------------------- */

// Element widths for symbols 0–105 (bar, space, bar, space…), then stop (106).
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE128_START_B = 104;
const CODE128_STOP = 106;

function widthsToBits(pattern, startWithBar = true) {
  let bar = startWithBar;
  let out = '';
  for (const ch of pattern) {
    const width = Number(ch);
    out += (bar ? '1' : '0').repeat(width);
    bar = !bar;
  }
  return out;
}

function encodeCode128(raw) {
  const value = String(raw);
  if (!value) throw new Error('Enter a value to encode.');
  if (!/^[\x20-\x7E]+$/.test(value)) {
    throw new Error('CODE128 accepts printable ASCII characters (letters, numbers and symbols).');
  }
  const codes = [CODE128_START_B];
  for (const ch of value) codes.push(ch.charCodeAt(0) - 32);
  let checksum = codes[0];
  for (let i = 1; i < codes.length; i += 1) checksum += codes[i] * i;
  checksum %= 103;
  codes.push(checksum);
  let bits = '';
  for (const code of codes) bits += widthsToBits(CODE128_PATTERNS[code]);
  bits += widthsToBits(CODE128_PATTERNS[CODE128_STOP]);
  return { bits, display: value };
}

/* -------------------------------------------------------------------------- */
/* Code 39                                                                     */
/* -------------------------------------------------------------------------- */

const CODE39_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';
const CODE39_PATTERNS = [
  'nnnwwnwnn', 'wnnwnnnnw', 'nnwwnnnnw', 'wnwwnnnnn', 'nnnwwnnnw', 'wnnwwnnnn',
  'nnwwwnnnn', 'nnnwnnwnw', 'wnnwnnwnn', 'nnwwnnwnn',
  'wnnnnwnnw', 'nnwnnwnnw', 'wnwnnwnnn', 'nnnnwwnnw', 'wnnnwwnnn', 'nnwnwwnnn',
  'nnnnnwwnw', 'wnnnnwwnn', 'nnwnnwwnn', 'nnnnwwwnn', 'wnnnnnnww', 'nnwnnnnww',
  'wnwnnnnwn', 'nnnnwnnww', 'wnnnwnnwn', 'nnwnwnnwn', 'nnnnnnwww', 'wnnnnnwwn',
  'nnwnnnwwn', 'nnnnwnwwn', 'wwnnnnnnw', 'nwwnnnnnw', 'wwwnnnnnn', 'nwnnwnnnw',
  'wwnnwnnnn', 'nwwnwnnnn', 'nwnnnnwnw', 'wwnnnnwnn', 'nwwnnnwnn', 'nwnwnwnnn',
  'nwnwnnnwn', 'nwnnnwnwn', 'nnnwnwnwn',
];
const CODE39_START_STOP = 'nwnnwnwnn';

function encodeCode39(raw) {
  const value = String(raw).toUpperCase();
  if (!value) throw new Error('Enter a value to encode.');
  for (const ch of value) {
    if (!CODE39_ALPHABET.includes(ch)) {
      throw new Error('CODE39 accepts A–Z, 0–9, space and - . $ / + %.');
    }
  }
  const charBits = (chars) => {
    let out = '';
    for (let i = 0; i < chars.length; i += 1) {
      // 5 bars and 4 spaces; every character starts and ends with a bar.
      out += (i % 2 === 0 ? '1' : '0').repeat(chars[i] === 'w' ? 3 : 1);
    }
    return out;
  };
  let bits = charBits(CODE39_START_STOP);
  for (const ch of value) {
    bits += '0' + charBits(CODE39_PATTERNS[CODE39_ALPHABET.indexOf(ch)]);
  }
  bits += '0' + charBits(CODE39_START_STOP);
  return { bits, display: value };
}

/* -------------------------------------------------------------------------- */
/* EAN / UPC                                                                   */
/* -------------------------------------------------------------------------- */

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const EAN13_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function eanChecksum(digits) {
  let total = 0;
  const reversed = String(digits).split('').reverse();
  reversed.forEach((digit, index) => {
    total += Number(digit) * (index % 2 === 0 ? 3 : 1);
  });
  return (10 - (total % 10)) % 10;
}

function encodeEan13(raw, { upc = false } = {}) {
  let digits = String(raw).replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits)) throw new Error('EAN/UPC values must contain digits only.');
  if (upc) {
    if (digits.length === 11) digits += eanChecksum(digits);
    if (digits.length !== 12) throw new Error('UPC-A needs 11 or 12 digits.');
    if (Number(digits[11]) !== eanChecksum(digits.slice(0, 11))) throw new Error('UPC-A check digit is invalid.');
    const display = digits;
    const full = `0${digits}`;
    const ean = buildEan13Bits(full);
    return { bits: ean, display, upc: true };
  }
  if (digits.length === 12) digits += eanChecksum(digits);
  if (digits.length !== 13) throw new Error('EAN-13 needs 12 or 13 digits.');
  if (Number(digits[12]) !== eanChecksum(digits.slice(0, 12))) throw new Error('EAN-13 check digit is invalid.');
  return { bits: buildEan13Bits(digits), display: digits };
}

function buildEan13Bits(digits) {
  const parity = EAN13_PARITY[Number(digits[0])];
  let bits = '101';
  for (let i = 1; i <= 6; i += 1) {
    const digit = Number(digits[i]);
    bits += parity[i - 1] === 'L' ? EAN_L[digit] : EAN_G[digit];
  }
  bits += '01010';
  for (let i = 7; i <= 12; i += 1) bits += EAN_R[Number(digits[i])];
  bits += '101';
  return bits;
}

function encodeEan8(raw) {
  let digits = String(raw).replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits)) throw new Error('EAN-8 must contain digits only.');
  if (digits.length === 7) digits += eanChecksum(digits);
  if (digits.length !== 8) throw new Error('EAN-8 needs 7 or 8 digits.');
  if (Number(digits[7]) !== eanChecksum(digits.slice(0, 7))) throw new Error('EAN-8 check digit is invalid.');
  let bits = '101';
  for (let i = 0; i < 4; i += 1) bits += EAN_L[Number(digits[i])];
  bits += '01010';
  for (let i = 4; i < 8; i += 1) bits += EAN_R[Number(digits[i])];
  bits += '101';
  return { bits, display: digits };
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

export const BARCODE_FORMATS = [
  { id: 'code128', label: 'Code 128', hint: 'Letters, numbers and symbols', placeholder: 'TASKIO-2026-001' },
  { id: 'code39', label: 'Code 39', hint: 'A–Z, 0–9 and - . $ / + %', placeholder: 'TASKIO 2026' },
  { id: 'ean13', label: 'EAN-13', hint: '12 or 13 digits (retail)', placeholder: '590123412345' },
  { id: 'ean8', label: 'EAN-8', hint: '7 or 8 digits (small retail)', placeholder: '9638507' },
  { id: 'upca', label: 'UPC-A', hint: '11 or 12 digits (North America)', placeholder: '03600029145' },
];

/**
 * Encode a value into a 1D barcode.
 * @returns {{ format: string, bits: string, display: string }}
 */
export function encodeBarcode(format, value) {
  const id = String(format || '').toLowerCase();
  const raw = String(value ?? '').trim();
  switch (id) {
    case 'code128': return { format: id, ...encodeCode128(raw) };
    case 'code39': return { format: id, ...encodeCode39(raw) };
    case 'ean13': return { format: id, ...encodeEan13(raw) };
    case 'upca': {
      // Leading zeros are significant for UPC-A, so pass the trimmed raw value.
      const encoded = encodeEan13(raw, { upc: true });
      return { format: id, ...encoded };
    }
    case 'ean8': return { format: id, ...encodeEan8(raw) };
    default: throw new Error('Choose a supported barcode format.');
  }
}

/**
 * Render an encoded barcode to a standalone SVG string.
 */
export function barcodeToSvg(format, value, {
  moduleWidth = 2,
  barHeight = 96,
  margin = 14,
  foreground = '#111827',
  background = '#ffffff',
  showText = true,
  fontSize = 14,
} = {}) {
  const encoded = encodeBarcode(format, value);
  const mw = Math.max(1, Number(moduleWidth) || 2);
  const height = Math.max(32, Number(barHeight) || 96);
  const pad = Math.max(0, Number(margin) || 0);
  const textHeight = showText ? Math.max(16, Number(fontSize) || 14) + 12 : 0;
  const bits = encoded.bits;
  const quiet = Math.max(10, pad > 0 ? Math.ceil(pad / mw) : 10);
  const totalModules = bits.length + quiet * 2;
  const width = Math.ceil(totalModules * mw);

  const bars = [];
  let index = 0;
  while (index < bits.length) {
    if (bits[index] === '1') {
      let run = 1;
      while (bits[index + run] === '1') run += 1;
      bars.push(`<rect x="${(quiet + index) * mw}" y="0" width="${run * mw}" height="${height}" />`);
      index += run;
    } else {
      index += 1;
    }
  }
  const label = showText
    ? `<text x="${width / 2}" y="${height + textHeight - 6}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="${Math.max(10, Number(fontSize) || 14)}" letter-spacing="${encoded.display.length > 18 ? '1' : '2'}" fill="${escapeHtml(foreground)}">${escapeHtml(encoded.display)}</text>`
    : '';
  const svgHeight = height + textHeight;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${svgHeight}" width="${width}" height="${svgHeight}" role="img" aria-label="${escapeHtml(`${format.toUpperCase()} barcode ${encoded.display}`)}" shape-rendering="crispEdges"><rect width="${width}" height="${svgHeight}" fill="${escapeHtml(background)}"/><g fill="${escapeHtml(foreground)}">${bars.join('')}</g>${label}</svg>`;
}
