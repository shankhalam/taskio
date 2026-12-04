/* ==========================================================================
   Taskio — core/charts.js
   Lightweight dependency-free SVG charts with native tooltips.
   ========================================================================== */

import { escapeHtml, fmtCompact } from './utils.js';

const palette = ['#5b5bd6', '#0f9d9d', '#e14b76', '#d98a09', '#2b7fd4', '#8b5cf6', '#0f9d76', '#e0791a'];

export function chartColor(index) {
  return palette[index % palette.length];
}

function niceMax(value) {
  if (value <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(value));
  const norm = value / pow;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * pow;
}

/* -------------------------------------------------------------------------- */
/* Line / area chart                                                           */
/* -------------------------------------------------------------------------- */

export function lineChart({
  labels = [],
  series = [],
  height = 210,
  width = 640,
  format = (v) => fmtCompact(v),
  area = true,
  showGrid = true,
} = {}) {
  if (!labels.length || !series.length) return `<div class="empty" style="padding:26px">No data to chart yet.</div>`;
  const padding = { top: 14, right: 12, bottom: 26, left: 44 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const allValues = series.flatMap((s) => s.values || []);
  const max = niceMax(Math.max(...allValues, 1));
  const x = (i) => padding.left + (labels.length === 1 ? innerW / 2 : (i / (labels.length - 1)) * innerW);
  const y = (v) => padding.top + innerH - (Math.max(0, v) / max) * innerH;

  const gridLines = showGrid
    ? Array.from({ length: 5 }, (_, i) => {
        const value = (max / 4) * i;
        const yy = y(value);
        return `<line class="grid-line" x1="${padding.left}" x2="${width - padding.right}" y1="${yy}" y2="${yy}"/>
          <text class="axis-label" x="${padding.left - 8}" y="${yy + 3}" text-anchor="end">${escapeHtml(format(value))}</text>`;
      }).join('')
    : '';

  const step = Math.max(1, Math.ceil(labels.length / 7));
  const xLabels = labels.map((label, i) => (i % step === 0 || i === labels.length - 1
    ? `<text class="axis-label" x="${x(i)}" y="${height - 8}" text-anchor="middle">${escapeHtml(label)}</text>`
    : '')).join('');

  const paths = series.map((s, si) => {
    const color = s.color || chartColor(si);
    const values = s.values || [];
    const points = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    const areaPath = `M ${x(0)},${y(0)} L ${points.split(' ').join(' L ')} L ${x(values.length - 1)},${y(0)} Z`;
    const dots = values.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.2" fill="${color}" stroke="var(--surface)" stroke-width="2"><title>${escapeHtml(labels[i])}: ${escapeHtml(format(v))}</title></circle>`).join('');
    return `${area ? `<path d="${areaPath}" fill="${color}" opacity="0.10"/>` : ''}
      <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      ${dots}`;
  }).join('');

  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Line chart">
    ${gridLines}${xLabels}${paths}
  </svg>
  ${series.length > 1 ? `<div class="chart-legend">${series.map((s, i) => `<span class="key"><span class="swatch" style="background:${s.color || chartColor(i)}"></span>${escapeHtml(s.name || '')}</span>`).join('')}</div>` : ''}`;
}

/* -------------------------------------------------------------------------- */
/* Bar chart                                                                   */
/* -------------------------------------------------------------------------- */

export function barChart({
  labels = [],
  series = [],
  height = 210,
  width = 640,
  format = (v) => fmtCompact(v),
  stacked = false,
} = {}) {
  if (!labels.length || !series.length) return `<div class="empty" style="padding:26px">No data to chart yet.</div>`;
  const padding = { top: 14, right: 12, bottom: 28, left: 46 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const totals = labels.map((_, i) => series.reduce((acc, s) => acc + (Number(s.values[i]) || 0), 0));
  const max = niceMax(Math.max(...totals, 1));
  const groupW = innerW / labels.length;
  const barW = stacked ? Math.min(30, groupW * 0.55) : Math.min(20, (groupW * 0.72) / series.length);

  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = (max / 4) * i;
    const yy = padding.top + innerH - (value / max) * innerH;
    return `<line class="grid-line" x1="${padding.left}" x2="${width - padding.right}" y1="${yy}" y2="${yy}"/>
      <text class="axis-label" x="${padding.left - 8}" y="${yy + 3}" text-anchor="end">${escapeHtml(format(value))}</text>`;
  }).join('');

  const bars = labels.map((label, i) => {
    const groupCenter = padding.left + groupW * i + groupW / 2;
    if (stacked) {
      let stackY = padding.top + innerH;
      return series.map((s, si) => {
        const value = Number(s.values[i]) || 0;
        const h = (value / max) * innerH;
        stackY -= h;
        return `<rect class="bar" x="${groupCenter - barW / 2}" y="${stackY}" width="${barW}" height="${Math.max(h, 0)}" rx="2" fill="${s.color || chartColor(si)}"><title>${escapeHtml(label)} — ${escapeHtml(s.name || '')}: ${escapeHtml(format(value))}</title></rect>`;
      }).join('');
    }
    return series.map((s, si) => {
      const value = Number(s.values[i]) || 0;
      const h = (value / max) * innerH;
      const xPos = groupCenter - (series.length * barW) / 2 + si * barW;
      return `<rect class="bar" x="${xPos + 1}" y="${padding.top + innerH - h}" width="${Math.max(barW - 2, 2)}" height="${Math.max(h, 0)}" rx="2" fill="${s.color || chartColor(si)}"><title>${escapeHtml(label)} — ${escapeHtml(s.name || '')}: ${escapeHtml(format(value))}</title></rect>`;
    }).join('');
  }).join('');

  const step = Math.max(1, Math.ceil(labels.length / 12));
  const xLabels = labels.map((label, i) => (i % step === 0
    ? `<text class="axis-label" x="${padding.left + groupW * i + groupW / 2}" y="${height - 9}" text-anchor="middle">${escapeHtml(label)}</text>`
    : '')).join('');

  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Bar chart">
    ${grid}${bars}${xLabels}
  </svg>
  ${series.length > 1 ? `<div class="chart-legend">${series.map((s, i) => `<span class="key"><span class="swatch" style="background:${s.color || chartColor(i)}"></span>${escapeHtml(s.name || '')}</span>`).join('')}</div>` : ''}`;
}

/* -------------------------------------------------------------------------- */
/* Donut chart                                                                 */
/* -------------------------------------------------------------------------- */

export function donutChart({
  items = [],
  size = 148,
  thickness = 15,
  centerValue = '',
  centerLabel = '',
  format = (v) => fmtCompact(v),
} = {}) {
  const total = items.reduce((acc, item) => acc + (Number(item.value) || 0), 0);
  if (total <= 0) {
    return `<div class="donut" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 100 100" width="${size}" height="${size}">
        <circle cx="50" cy="50" r="${42}" fill="none" stroke="var(--surface-3)" stroke-width="${thickness}"/>
      </svg>
      <div class="donut-center"><strong>—</strong><span>${escapeHtml(centerLabel)}</span></div>
    </div>`;
  }
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = items.filter((item) => item.value > 0).map((item, i) => {
    const fraction = item.value / total;
    const dash = fraction * circumference;
    const seg = `<circle cx="50" cy="50" r="${radius}" fill="none"
      stroke="${item.color || chartColor(i)}" stroke-width="${thickness}"
      stroke-dasharray="${dash} ${circumference - dash}"
      stroke-dashoffset="${-offset}" transform="rotate(-90 50 50)" stroke-linecap="butt">
      <title>${escapeHtml(item.label)}: ${escapeHtml(format(item.value))} (${Math.round(fraction * 100)}%)</title>
    </circle>`;
    offset += dash;
    return seg;
  }).join('');

  return `<div class="donut-wrap">
    <div class="donut" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 100 100" width="${size}" height="${size}" role="img" aria-label="Donut chart">
        <circle cx="50" cy="50" r="${radius}" fill="none" stroke="var(--surface-3)" stroke-width="${thickness}"/>
        ${segments}
      </svg>
      <div class="donut-center"><strong>${escapeHtml(centerValue || format(total))}</strong><span>${escapeHtml(centerLabel)}</span></div>
    </div>
    <div class="chart-legend" style="flex-direction:column;gap:6px;margin:0">
      ${items.slice(0, 8).map((item, i) => `<span class="key"><span class="swatch" style="background:${item.color || chartColor(i)}"></span>${escapeHtml(item.label)} <span class="muted" style="margin-left:auto">${escapeHtml(format(item.value))}</span></span>`).join('')}
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Sparkline                                                                   */
/* -------------------------------------------------------------------------- */

export function sparkline(values = [], { width = 120, height = 34, color = 'var(--accent)' } = {}) {
  if (!values.length) return '';
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const points = values.map((value, i) => {
    const x = (i / Math.max(values.length - 1, 1)) * width;
    const y = height - ((value - min) / range) * (height - 4) - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">
    <polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

/* -------------------------------------------------------------------------- */
/* Progress ring                                                               */
/* -------------------------------------------------------------------------- */

export function progressRing(percent = 0, { size = 52, thickness = 5, color = 'var(--accent)' } = {}) {
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const dash = (pct / 100) * c;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${pct}%">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="${thickness}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${thickness}"
      stroke-linecap="round" stroke-dasharray="${dash} ${c - dash}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
  </svg>`;
}
