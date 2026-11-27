const KEYS = ['bg', 'surface', 'ink', 'ink2', 'muted', 'line', 'accent', 'cold', 'warm', 'famine', 'critical', 'food', 'pos', 'neg', 'other',
  's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];

export function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const t = { dark: matchMedia('(prefers-color-scheme: dark)').matches, series: [] };
  for (const k of KEYS) t[k] = cs.getPropertyValue(`--${k}`).trim();
  for (let i = 1; i <= 8; i++) t.series.push(t[`s${i}`]);
  return t;
}

export function onThemeChange(cb) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', cb);
}

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixHex(a, b, t) {
  const p = rgb(a);
  const q = rgb(b);
  return `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * t)).join(',')})`;
}

export function alpha(hex, a) {
  return `rgba(${rgb(hex).join(',')},${a})`;
}

export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: canvas.clientWidth, h: canvas.clientHeight };
}

export const fmtInt = (v) => Math.round(v).toLocaleString('en-US');

export function eventLabel(spec) {
  if (spec.type === 'famine') return `飢饉 ×${spec.factor}`;
  if (spec.type === 'temperature') return `${spec.delta < 0 ? '寒冷化' : '温暖化'} ${spec.delta > 0 ? '+' : '−'}${Math.abs(spec.delta)}°`;
  return '天変地異';
}

export function eventColor(spec, theme) {
  if (spec.type === 'famine') return theme.famine;
  if (spec.type === 'temperature') return spec.delta < 0 ? theme.cold : theme.warm;
  return theme.critical;
}

export function eventEnd(spec, totalTicks) {
  if (spec.type === 'cataclysm') return spec.tick;
  return spec.duration == null ? totalTicks : Math.min(totalTicks, spec.tick + spec.duration);
}
