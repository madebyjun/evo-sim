import { TRAIT_NAMES, BRAIN_INPUTS, BRAIN_HIDDEN, BRAIN_OUTPUTS } from '../contract/constants.js';
import { fitCanvas, alpha, fmtInt } from './theme.js';

/** @typedef {import('../contract/types.d.ts').CreatureDetail} CreatureDetail */
/** @typedef {import('../contract/types.d.ts').CreatureView} CreatureView */
/** @typedef {import('../contract/types.d.ts').StatsSample} StatsSample */

const STAGE_LABEL = { juvenile: '幼体', adult: '成体', elder: '老体' };
const num = (v) => (Math.abs(v) >= 100 ? fmtInt(v) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

export function createInspector(root, { onSelect }) {
  root.innerHTML = `<div class="empty">—</div>`;
  let theme = null;
  let built = false;
  let brainCanvas = null;
  /** @type {CreatureDetail} */
  let last = null;

  function build() {
    root.innerHTML = `
      <div class="insp-head"></div>
      <div class="insp-meta"></div>
      <div class="insp-body">
        <div class="traits">${TRAIT_NAMES.map((n) => `<span class="n">${n}</span><span class="v" data-v="${n}"></span><span class="bar" data-b="${n}"><span class="sd"></span><span class="mean"></span><span class="dot"></span></span>`).join('')}</div>
        <canvas id="brain"></canvas>
      </div>`;
    brainCanvas = root.querySelector('#brain');
    built = true;
  }

  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-id]');
    if (b) onSelect(Number(b.dataset.id));
  });

  function drawBrain(detail) {
    const { ctx, w, h } = fitCanvas(brainCanvas);
    ctx.clearRect(0, 0, w, h);
    const nIn = BRAIN_INPUTS.length;
    const nOut = BRAIN_OUTPUTS.length;
    const brain = detail.genome.brain;
    const inputs = detail.brainInputs;
    const hidden = [];
    for (let j = 0; j < BRAIN_HIDDEN; j++) {
      const base = j * (nIn + 1);
      let sum = brain[base + nIn];
      for (let i = 0; i < nIn; i++) sum += brain[base + i] * inputs[i];
      hidden.push(Math.tanh(sum));
    }
    const outBase = BRAIN_HIDDEN * (nIn + 1);
    ctx.font = '11px system-ui, sans-serif';
    const xIn = 138;
    const xOut = w - 92;
    const xHid = (xIn + xOut) / 2;
    const yAt = (i, n) => 12 + ((h - 24) * (i + 0.5)) / n;
    const edge = (x0, y0, x1, y1, weight) => {
      const a = Math.min(1, Math.abs(weight) / 1.6);
      if (a < 0.08) return;
      ctx.strokeStyle = alpha(weight >= 0 ? theme.pos : theme.neg, 0.12 + a * 0.6);
      ctx.lineWidth = 0.5 + a * 1.8;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    for (let j = 0; j < BRAIN_HIDDEN; j++) {
      for (let i = 0; i < nIn; i++) edge(xIn, yAt(i, nIn), xHid, yAt(j, BRAIN_HIDDEN), brain[j * (nIn + 1) + i]);
      for (let k = 0; k < nOut; k++) edge(xHid, yAt(j, BRAIN_HIDDEN), xOut, yAt(k, nOut), brain[outBase + k * (BRAIN_HIDDEN + 1) + j]);
    }
    const node = (x, y, v) => {
      ctx.beginPath();
      ctx.arc(x, y, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.fillStyle = alpha(v >= 0 ? theme.pos : theme.neg, Math.min(1, Math.abs(v)));
      ctx.fill();
      ctx.strokeStyle = theme.ink2;
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    ctx.textBaseline = 'middle';
    for (let i = 0; i < nIn; i++) {
      const y = yAt(i, nIn);
      node(xIn, y, inputs[i]);
      ctx.textAlign = 'right';
      ctx.fillStyle = theme.ink2;
      ctx.fillText(BRAIN_INPUTS[i], xIn - 46, y);
      ctx.fillStyle = theme.ink;
      ctx.fillText(inputs[i].toFixed(2), xIn - 12, y);
    }
    for (let j = 0; j < BRAIN_HIDDEN; j++) node(xHid, yAt(j, BRAIN_HIDDEN), hidden[j]);
    for (let k = 0; k < nOut; k++) {
      const y = yAt(k, nOut);
      node(xOut, y, detail.brainOutputs[k]);
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.ink;
      ctx.fillText(detail.brainOutputs[k].toFixed(2), xOut + 12, y);
      ctx.fillStyle = theme.ink2;
      ctx.fillText(BRAIN_OUTPUTS[k], xOut + 44, y);
    }
  }

  /**
   * @param {number} id
   * @param {CreatureDetail | null} detail
   * @param {CreatureView | null} view
   * @param {StatsSample | null} sample
   * @param {string} speciesColor
   */
  function update(id, detail, view, sample, speciesColor) {
    if (id < 0) {
      built = false;
      last = null;
      root.innerHTML = `<div class="empty">—</div>`;
      return;
    }
    if (!built) build();
    const d = detail || last;
    if (detail) last = detail;
    const gone = !view;
    root.querySelector('.insp-head').innerHTML =
      `<h2>#${id}</h2>` +
      (d ? `<span><i class="sw" style="--c:${speciesColor}"></i>種 ${d.species}</span>` : '') +
      (gone ? `<span class="gone">不在</span>` : `<span>${STAGE_LABEL[view.stage]}</span>`);
    const parents = d && d.parents ? d.parents.map((p) => `<button data-id="${p}">#${p}</button>`).join(' ') : '—';
    root.querySelector('.insp-meta').innerHTML = d ? [
      `<span>世代 <b>${d.generation}</b></span>`,
      view ? `<span>齢 <b>${fmtInt(view.age)}</b></span>` : '',
      view ? `<span>エネルギー <span class="meter"><b style="width:${(view.energy * 100).toFixed(0)}%"></b></span></span>` : '',
      `<span>親 ${parents}</span>`,
      `<span>子 <b>${d.children}</b></span>`,
    ].join('') : '';
    root.querySelector('.insp-body').style.opacity = gone ? '0.45' : '1';
    if (!d) return;
    for (const name of TRAIT_NAMES) {
      const v = d.genome.traits[name];
      root.querySelector(`[data-v="${name}"]`).textContent = num(v);
      const bar = root.querySelector(`[data-b="${name}"]`);
      const st = sample && sample.traits[name];
      const sd = st ? Math.max(st.sd, Math.abs(st.mean) * 0.02, 1e-6) : 1;
      const mean = st ? st.mean : v;
      const pos = (x) => `${(Math.max(0, Math.min(1, 0.5 + (x - mean) / (sd * 7))) * 100).toFixed(1)}%`;
      bar.children[0].style.left = pos(mean - sd);
      bar.children[0].style.width = `${(100 / 3.5).toFixed(1)}%`;
      bar.children[1].style.left = '50%';
      bar.children[2].style.left = pos(v);
      bar.style.visibility = st && st.sd > 0 ? 'visible' : 'hidden';
    }
    drawBrain(d);
  }

  return {
    update,
    setTheme(t) { theme = t; if (built && last) drawBrain(last); },
  };
}
