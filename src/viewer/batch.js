import { fmtInt, eventLabel } from './theme.js';

/** @typedef {import('../contract/types.d.ts').BatchResult} BatchResult */
/** @typedef {import('../contract/types.d.ts').BatchRunResult} BatchRunResult */

const TYPE_LABEL = { famine: '飢饉', temperature: '温度', cataclysm: '天変地異' };

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
  return out;
}

export function createBatchPanel(root, { onOpenSeed }) {
  /** @type {BatchResult} */
  let result = null;
  const tip = document.createElement('div');
  tip.id = 'tip';
  tip.hidden = true;
  document.body.append(tip);

  /**
   * run.survived をそのまま色にしない：それは最終結果で、どのイベントで落ちたかを区別できない。
   * @param {BatchRunResult} run
   */
  function survivedEvent(run, i) {
    return run.survived || i + 1 < run.preCatastrophe.length;
  }

  function render() {
    if (!result) {
      root.innerHTML = `<div class="empty">—</div>`;
      return;
    }
    const byKey = new Map();
    for (const run of result.runs) {
      run.preCatastrophe.forEach((p, i) => {
        const key = `${p.tick}:${p.type}`;
        if (!byKey.has(key)) byKey.set(key, { tick: p.tick, type: p.type, pts: [] });
        byKey.get(key).pts.push({ run, p, i, ok: survivedEvent(run, i) });
      });
    }
    const facets = [...byKey.values()].sort((a, b) => a.tick - b.tick);
    const all = facets.flatMap((f) => f.pts);
    if (!all.length) {
      root.innerHTML = `<div class="empty">—</div>`;
      return;
    }
    const xs = all.map((d) => d.p.diversity);
    const xLo = Math.min(...xs);
    const xHi = Math.max(...xs);
    const xPad = (xHi - xLo || 1) * 0.06;
    const width = Math.max(280, root.clientWidth - 28);
    const avail = root.clientHeight - 24 - 28 - 28;
    const height = Math.max(90, Math.min(230, Math.floor(avail / facets.length) - 32));
    const m = { l: 40, r: 10, t: 6, b: 20 };
    const xOf = (v) => m.l + ((v - (xLo - xPad)) / (xHi - xLo + 2 * xPad)) * (width - m.l - m.r);
    const xt = niceTicks(xLo - xPad, xHi + xPad, Math.max(3, Math.floor(width / 90)));

    let html = `<div class="batch-head"><span>${result.runs.length} runs</span><span class="spacer"></span>
      <span class="k"><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="var(--pos)"/></svg>生存</span>
      <span class="k"><svg viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="var(--neg)" stroke-width="1.8" stroke-linecap="round"/></svg>絶滅</span></div>`;
    facets.forEach((f) => {
      const spec = result.scenario.events.find((e) => e.tick === f.tick && e.type === f.type);
      const yHi = Math.max(...f.pts.map((d) => d.p.population)) * 1.08 || 1;
      const yOf = (v) => m.t + (1 - v / yHi) * (height - m.t - m.b);
      const yt = niceTicks(0, yHi, 3);
      const ok = f.pts.filter((d) => d.ok).length;
      let svg = '';
      for (const v of yt) svg += `<line class="grid" x1="${m.l}" x2="${width - m.r}" y1="${yOf(v)}" y2="${yOf(v)}"/><text x="${m.l - 6}" y="${yOf(v) + 3.5}" text-anchor="end">${fmtInt(v)}</text>`;
      for (const v of xt) svg += `<text x="${xOf(v)}" y="${height - 5}" text-anchor="middle">${v}</text>`;
      const order = [...f.pts].sort((a, b) => Number(b.ok) - Number(a.ok));
      order.forEach((d) => {
        const x = xOf(d.p.diversity).toFixed(1);
        const y = yOf(d.p.population).toFixed(1);
        const n = result.runs.indexOf(d.run);
        const mark = d.ok
          ? `<circle class="alive" cx="${x}" cy="${y}" r="4.5"/>`
          : `<path class="dead" d="M${x - 4} ${y - 4}l8 8M${+x + 4} ${y - 4}l-8 8"/>`;
        svg += `<g class="pt" data-run="${n}" data-f="${d.i}">${mark}<circle class="hit" cx="${x}" cy="${y}" r="9"/></g>`;
      });
      html += `<div class="facet"><h3><time>${fmtInt(f.tick)}</time>${spec ? eventLabel(spec) : TYPE_LABEL[f.type]}<span>生存 ${ok} / ${f.pts.length}</span></h3>
        <svg viewBox="0 0 ${width} ${height}" height="${height}">${svg}</svg></div>`;
    });
    html += `<div class="batch-head" style="margin:4px 0 0 ${m.l}px"><span>直前の多様性 →</span><span class="spacer"></span><span>↑ 直前の個体数</span></div>`;
    root.innerHTML = html;
  }

  root.addEventListener('pointermove', (ev) => {
    const g = ev.target.closest && ev.target.closest('.pt');
    if (!g || !result) { tip.hidden = true; return; }
    const run = result.runs[Number(g.dataset.run)];
    const p = run.preCatastrophe[Number(g.dataset.f)];
    tip.textContent = `seed ${run.seed}\n多様性 ${p.diversity.toFixed(2)} · 個体数 ${fmtInt(p.population)} · 種 ${p.species}\n${run.extinctAt == null ? `最終 ${fmtInt(run.finalPopulation)}` : `絶滅 ${fmtInt(run.extinctAt)}`}`;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(window.innerWidth - r.width - 8, ev.clientX + 12)}px`;
    tip.style.top = `${Math.max(8, ev.clientY - r.height - 10)}px`;
  });
  root.addEventListener('pointerleave', () => { tip.hidden = true; });
  root.addEventListener('click', (ev) => {
    const g = ev.target.closest('.pt');
    if (g && result) onOpenSeed({ ...result.scenario, seed: result.runs[Number(g.dataset.run)].seed });
  });
  new ResizeObserver(() => { if (!root.hidden) render(); }).observe(root);

  return {
    /** @param {BatchResult} r */
    set(r) { result = r; render(); },
    render,
    get loaded() { return !!result; },
  };
}
