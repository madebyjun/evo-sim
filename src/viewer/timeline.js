import { TRAIT_NAMES } from '../contract/constants.js';
import { fitCanvas, alpha, fmtInt, eventLabel, eventColor, eventEnd } from './theme.js';

/** @typedef {import('../contract/types.d.ts').StatsSample} StatsSample */
/** @typedef {import('../contract/types.d.ts').SimEvent} SimEvent */

const SPEEDS = [1, 2, 4, 8, 16, 32, 64, 128];
const PLAY = '<svg viewBox="0 0 12 12"><path d="M2.5 1v10l8.5-5z"/></svg>';
const PAUSE = '<svg viewBox="0 0 12 12"><path d="M2 1h3v10H2zM7 1h3v10H7z"/></svg>';

const fmtK = (t) => (t >= 1000 ? `${+(t / 1000).toFixed(1)}k` : String(t));

function niceStep(span, target) {
  const raw = span / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function sampleIndex(stats, tick) {
  let lo = 0;
  let hi = stats.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (stats[mid].tick <= tick) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function createTimeline(root, { onSeek, onTogglePlay, onSpeed }) {
  root.innerHTML = `
    <div class="row seek" style="flex:0 0 46px">
      <div class="gutter"><button id="play" aria-label="再生"></button>
        <select id="speed" aria-label="速度">${SPEEDS.map((s) => `<option value="${s}">×${s}</option>`).join('')}</select>
        <output id="tick"></output></div>
      <div class="plot"><canvas data-k="seek"></canvas></div>
    </div>
    <div class="row" style="flex:5"><div class="gutter"><label>個体数</label><output data-o="population"></output></div><div class="plot"><canvas data-k="population"></canvas></div></div>
    <div class="row" style="flex:5"><div class="gutter"><select id="trait" aria-label="形質">${TRAIT_NAMES.map((n) => `<option>${n}</option>`).join('')}</select><output data-o="trait"></output></div><div class="plot"><canvas data-k="trait"></canvas></div></div>
    <div class="row" style="flex:4"><div class="gutter"><label>多様性</label><output data-o="diversity"></output></div><div class="plot"><canvas data-k="diversity"></canvas></div></div>
    <div class="row" style="flex:4"><div class="gutter"><label>温度</label><output data-o="temperature"></output></div><div class="plot"><canvas data-k="temperature"></canvas></div></div>
    <div class="row" style="flex:6"><div class="gutter"><label>種</label><div class="legend"></div></div><div class="plot"><canvas data-k="species"></canvas></div></div>
    <div class="cursor" id="hoverline" hidden><span></span></div>
    <div class="cursor" id="playhead"></div>`;

  const $ = (sel) => root.querySelector(sel);
  const canvases = Object.fromEntries([...root.querySelectorAll('canvas')].map((c) => [c.dataset.k, c]));
  const outputs = Object.fromEntries([...root.querySelectorAll('output[data-o]')].map((o) => [o.dataset.o, o]));
  const playBtn = $('#play');
  const speedSel = $('#speed');
  const traitSel = $('#trait');
  const tickOut = $('#tick');
  const legend = $('.legend');
  const playhead = $('#playhead');
  const hoverline = $('#hoverline');
  const hoverLabel = hoverline.querySelector('span');

  let theme = null;
  let total = 1;
  let scenario = null;
  /** @type {StatsSample[]} */
  let stats = [];
  /** @type {SimEvent[]} */
  let events = [];
  let computedUntil = 0;
  let trait = TRAIT_NAMES[0];
  let speciesOrder = [];
  let slotOf = () => 8;
  let tick = 0;
  let hoverTick = -1;
  let dirty = true;
  let readoutKey = '';
  let legendKey = '';
  let plotLeft = 0;
  let plotWidth = 1;

  function measure() {
    const a = root.getBoundingClientRect();
    const b = canvases.seek.getBoundingClientRect();
    plotLeft = b.left - a.left;
    plotWidth = Math.max(1, b.width);
    dirty = true;
    placeCursors();
  }
  new ResizeObserver(measure).observe(root);

  const xOf = (t) => (t / total) * plotWidth;

  function placeCursors() {
    playhead.style.transform = `translateX(${plotLeft + xOf(tick) - 0.75}px)`;
    hoverline.hidden = hoverTick < 0;
    if (hoverTick >= 0) {
      hoverline.style.transform = `translateX(${plotLeft + xOf(hoverTick)}px)`;
      hoverline.classList.toggle('flip', xOf(hoverTick) > plotWidth - 70);
      hoverLabel.textContent = fmtInt(hoverTick);
    }
  }

  function bandFill(ctx, e, c, x0, x1, a) {
    if (e.type === 'cataclysm' || e.duration != null) return alpha(c, a);
    const g = ctx.createLinearGradient(x0, 0, Math.min(x1, x0 + plotWidth * 0.08), 0);
    g.addColorStop(0, alpha(c, a));
    g.addColorStop(1, alpha(c, 0));
    return g;
  }

  function drawEventBands(ctx, h) {
    for (const e of scenario.events) {
      const c = eventColor(e, theme);
      const x0 = xOf(e.tick);
      const x1 = xOf(eventEnd(e, total));
      const past = e.tick <= computedUntil;
      if (x1 > x0) {
        ctx.fillStyle = bandFill(ctx, e, c, x0, x1, past ? 0.1 : 0.04);
        ctx.fillRect(x0, 0, x1 - x0, h);
      }
      ctx.fillStyle = alpha(c, past ? 0.55 : 0.25);
      ctx.fillRect(Math.round(x0), 0, 1, h);
    }
  }

  function drawSeek() {
    const { ctx, w, h } = fitCanvas(canvases.seek);
    ctx.clearRect(0, 0, w, h);
    const y = 21;
    ctx.fillStyle = theme.line;
    ctx.beginPath();
    ctx.roundRect(0, y - 2, w, 4, 2);
    ctx.fill();
    ctx.fillStyle = theme.ink2;
    ctx.beginPath();
    ctx.roundRect(0, y - 2, Math.max(4, xOf(computedUntil)), 4, 2);
    ctx.fill();

    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    const step = niceStep(total, Math.max(3, Math.floor(w / 110)));
    ctx.fillStyle = theme.muted;
    for (let t = 0; t <= total; t += step) {
      const x = xOf(t);
      ctx.fillRect(Math.min(w - 1, Math.round(x)), y + 5, 1, 4);
      ctx.textAlign = t === 0 ? 'left' : x > w - 16 ? 'right' : 'center';
      ctx.fillText(fmtK(t), x, y + 21);
    }

    const happened = new Set(events.filter((e) => e.type === 'catastrophe').map((e) => e.spec.tick));
    ctx.textAlign = 'left';
    for (const e of scenario.events) {
      const c = eventColor(e, theme);
      const done = happened.has(e.tick);
      const x0 = xOf(e.tick);
      const x1 = xOf(eventEnd(e, total));
      ctx.globalAlpha = done ? 1 : 0.45;
      if (x1 > x0) {
        ctx.fillStyle = bandFill(ctx, e, c, x0, x1, 0.32);
        ctx.fillRect(x0, y - 6, x1 - x0, 12);
      }
      ctx.fillStyle = c;
      if (e.type === 'cataclysm') {
        ctx.beginPath();
        ctx.moveTo(x0, y - 7); ctx.lineTo(x0 + 6, y); ctx.lineTo(x0, y + 7); ctx.lineTo(x0 - 6, y);
        ctx.fill();
      } else {
        ctx.fillRect(x0 - 1, y - 7, 2, 14);
      }
      ctx.fillStyle = theme.ink2;
      const label = eventLabel(e);
      const lw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(x0 + (e.type === 'cataclysm' ? 9 : 4), w - lw), y - 10);
      ctx.globalAlpha = 1;
    }
    for (const e of events) {
      if (e.type === 'speciation') {
        const slot = slotOf(e.species);
        if (slot > 7) continue;
        ctx.fillStyle = theme.series[slot];
        ctx.beginPath();
        ctx.arc(xOf(e.tick), y, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.type === 'extinction') {
        const x = xOf(e.tick);
        ctx.strokeStyle = theme.critical;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5);
        ctx.stroke();
      }
    }
  }

  function drawLine(key, get, opts = {}) {
    const { ctx, w, h } = fitCanvas(canvases[key]);
    ctx.clearRect(0, 0, w, h);
    drawEventBands(ctx, h);
    // 個体数 0 のサンプルを形質の線に含めない：平均が 0 と記録されるので、絶滅の瞬間に線が 0 へ落ちて縦軸も潰れる。
    const rows = opts.living ? stats.filter((s) => s.population > 0) : stats;
    if (!rows.length) return;
    const stride = Math.max(1, Math.floor(rows.length / (w * 2)));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < rows.length; i += stride) {
      const v = get(rows[i]);
      const d = opts.sd ? opts.sd(rows[i]) : 0;
      if (v - d < lo) lo = v - d;
      if (v + d > hi) hi = v + d;
    }
    if (opts.zero) lo = 0;
    if (hi - lo < 1e-9) { hi += 1; lo -= opts.zero ? 0 : 1; }
    const pad = 7;
    const yOf = (v) => pad + (1 - (v - lo) / (hi - lo)) * (h - pad * 2);
    if (opts.sd) {
      ctx.beginPath();
      for (let i = 0; i < rows.length; i += stride) ctx.lineTo(xOf(rows[i].tick), yOf(get(rows[i]) + opts.sd(rows[i])));
      for (let i = (Math.ceil(rows.length / stride) - 1) * stride; i >= 0; i -= stride) ctx.lineTo(xOf(rows[i].tick), yOf(get(rows[i]) - opts.sd(rows[i])));
      ctx.closePath();
      ctx.fillStyle = alpha(theme.accent, 0.2);
      ctx.fill();
    }
    ctx.beginPath();
    for (let i = 0; i < rows.length; i += stride) ctx.lineTo(xOf(rows[i].tick), yOf(get(rows[i])));
    ctx.strokeStyle = opts.sd ? theme.accent : theme.ink2;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.font = '10.5px system-ui, sans-serif';
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'right';
    const f = opts.fmt || ((v) => (Math.abs(v) >= 100 ? fmtInt(v) : (+v.toFixed(2)).toString()));
    ctx.textBaseline = 'middle';
    for (const [text, y] of [[f(hi), 8], [f(lo), h - 8]]) {
      ctx.fillStyle = alpha(theme.surface, 0.8);
      ctx.fillRect(w - ctx.measureText(text).width - 6, y - 7, ctx.measureText(text).width + 6, 14);
      ctx.fillStyle = theme.muted;
      ctx.fillText(text, w - 2, y);
    }
  }

  function drawStream() {
    const { ctx, w, h } = fitCanvas(canvases.species);
    ctx.clearRect(0, 0, w, h);
    drawEventBands(ctx, h);
    if (!stats.length) return;
    const stride = Math.max(1, Math.floor(stats.length / (w * 2)));
    const idx = [];
    for (let i = 0; i < stats.length; i += stride) idx.push(i);
    let maxPop = 1;
    for (const i of idx) if (stats[i].population > maxPop) maxPop = stats[i].population;
    const scale = (h - 8) / maxPop;
    const mid = h / 2;
    const lower = idx.map((i) => mid + (stats[i].population * scale) / 2);
    for (const id of speciesOrder) {
      const upper = idx.map((i, j) => lower[j] - (stats[i].species[id] || 0) * scale);
      layer(theme.series[slotOf(id)], upper);
    }
    layer(theme.other, idx.map((i) => mid - (stats[i].population * scale) / 2));

    function layer(color, upper) {
      ctx.beginPath();
      for (let j = 0; j < idx.length; j++) ctx.lineTo(xOf(stats[idx[j]].tick), lower[j]);
      for (let j = idx.length - 1; j >= 0; j--) ctx.lineTo(xOf(stats[idx[j]].tick), upper[j]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 0.75;
      ctx.stroke();
      for (let j = 0; j < idx.length; j++) lower[j] = upper[j];
    }
  }

  function redraw() {
    if (!theme || !scenario) return;
    drawSeek();
    drawLine('population', (s) => s.population, { zero: true });
    drawLine('trait', (s) => s.traits[trait].mean, { sd: (s) => s.traits[trait].sd, living: true });
    drawLine('diversity', (s) => s.diversity, { zero: true });
    drawLine('temperature', (s) => s.temperature, { fmt: (v) => `${v.toFixed(1)}°` });
    drawStream();
  }

  function updateReadout() {
    const t = hoverTick >= 0 ? Math.min(hoverTick, computedUntil) : tick;
    const i = sampleIndex(stats, t);
    const key = `${i}|${trait}|${stats.length && i === stats.length - 1}`;
    tickOut.textContent = fmtInt(tick);
    if (key === readoutKey) return;
    readoutKey = key;
    if (i < 0) return;
    const s = stats[i];
    const num = (v) => (Math.abs(v) >= 100 ? fmtInt(v) : v.toFixed(2));
    outputs.population.textContent = fmtInt(s.population);
    outputs.trait.innerHTML = `${num(s.traits[trait].mean)} <small>±${num(s.traits[trait].sd)}</small>`;
    outputs.diversity.textContent = s.diversity.toFixed(2);
    outputs.temperature.textContent = `${s.temperature.toFixed(1)}°`;
    const live = speciesOrder.filter((id) => s.species[id] > 0);
    const rest = s.population - live.reduce((n, id) => n + s.species[id], 0);
    const lk = `${live.join()}|${rest > 0}`;
    if (lk !== legendKey) {
      legendKey = lk;
      legend.innerHTML = live.map((id) => `<span style="--c:${theme.series[slotOf(id)]}"><i></i>${id}</span>`).join('') +
        (rest > 0 ? `<span style="--c:${theme.other}"><i></i>他</span>` : '');
    }
  }

  function tickAt(clientX) {
    const x = clientX - canvases.seek.getBoundingClientRect().left;
    return Math.max(0, Math.min(total, Math.round((x / plotWidth) * total)));
  }

  let dragging = false;
  root.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.gutter') || ev.button !== 0) return;
    dragging = true;
    root.setPointerCapture(ev.pointerId);
    onSeek(Math.min(tickAt(ev.clientX), computedUntil));
    ev.preventDefault();
  });
  root.addEventListener('pointermove', (ev) => {
    const inPlot = dragging || (ev.target.closest && ev.target.closest('.plot'));
    hoverTick = inPlot ? tickAt(ev.clientX) : -1;
    if (dragging) onSeek(Math.min(hoverTick, computedUntil));
    placeCursors();
    updateReadout();
  });
  const endDrag = () => { dragging = false; };
  root.addEventListener('pointerup', endDrag);
  root.addEventListener('pointercancel', endDrag);
  root.addEventListener('pointerleave', () => {
    if (dragging) return;
    hoverTick = -1;
    placeCursors();
    updateReadout();
  });
  playBtn.addEventListener('click', () => onTogglePlay());
  speedSel.addEventListener('change', () => { onSpeed(Number(speedSel.value)); speedSel.blur(); });
  traitSel.addEventListener('change', () => { trait = traitSel.value; dirty = true; readoutKey = ''; traitSel.blur(); });

  return {
    speeds: SPEEDS,
    setTheme(t) { theme = t; dirty = true; legendKey = ''; readoutKey = ''; },
    setScenario(s, totalTicks) {
      scenario = s; total = Math.max(1, totalTicks); stats = []; events = []; computedUntil = 0; tick = 0;
      dirty = true; readoutKey = ''; legendKey = '';
      measure();
    },
    setData(nextStats, nextEvents, until, order, slot) {
      stats = nextStats; events = nextEvents; computedUntil = until; speciesOrder = order; slotOf = slot;
      dirty = true; readoutKey = '';
    },
    setPlayhead(t) { tick = t; placeCursors(); },
    setPlayState(playing, waiting) {
      playBtn.innerHTML = playing ? PAUSE : PLAY;
      playBtn.classList.toggle('waiting', waiting);
    },
    setSpeed(s) { speedSel.value = String(s); },
    setTrait(name) { trait = name; traitSel.value = name; dirty = true; readoutKey = ''; },
    sampleAt(t) { const i = sampleIndex(stats, t); return i < 0 ? null : stats[i]; },
    draw() {
      if (dirty) { dirty = false; redraw(); }
      updateReadout();
    },
  };
}
