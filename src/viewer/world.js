import { fitCanvas, mixHex, alpha, eventLabel, eventColor, eventEnd } from './theme.js';

/** @typedef {import('../contract/types.d.ts').Frame} Frame */
/** @typedef {import('../contract/types.d.ts').Scenario} Scenario */

const HUE_BUCKETS = 36;
const STAGES = { juvenile: 0, adult: 1, elder: 2 };
const SCAR_TICKS = 1800;
const FOLLOW_ZOOM = 2;
const BODY_SCALE = 5;
const MIN_BODY = 1.5;

const wrapDelta = (d, size) => d - size * Math.round(d / size);

export function createWorld(canvas, chipsEl) {
  /** @type {Scenario} */
  let scenario = null;
  let catastrophes = [];
  /** @type {Frame} */
  let frame = null;
  let theme = null;
  let hueColors = [];
  let colorMode = 'hue';
  let speciesIndex = () => 0;
  let selectedId = -1;
  let senseRange = 0;
  let tempSpan = 1;
  let dirty = true;
  let chipKey = '';
  const cam = { x: 0, y: 0, zoom: 1 };
  /** @type {number[][]} */
  let buckets = [];

  function setTheme(t) {
    theme = t;
    hueColors = Array.from({ length: HUE_BUCKETS }, (_, i) =>
      `oklch(${t.dark ? 0.74 : 0.58} ${t.dark ? 0.15 : 0.17} ${(i + 0.5) * (360 / HUE_BUCKETS)})`);
    dirty = true;
  }

  function setCatastrophes(list) {
    catastrophes = list;
    chipKey = null;
  }

  function setScenario(s) {
    scenario = s;
    catastrophes = [];
    frame = null;
    cam.x = s.world.width / 2;
    cam.y = s.world.height / 2;
    cam.zoom = 1;
    const maxDelta = s.events.reduce((m, e) => (e.type === 'temperature' ? Math.max(m, Math.abs(e.delta)) : m), 0);
    tempSpan = Math.max(1, s.temperature.seasonAmplitude + maxDelta);
    dirty = true;
  }

  function colorCount() {
    return colorMode === 'hue' ? HUE_BUCKETS : 9;
  }

  function colorOf(k) {
    if (colorMode === 'hue') return hueColors[k];
    return k < 8 ? theme.series[k] : theme.other;
  }

  function selected() {
    if (!frame || selectedId < 0) return null;
    const list = frame.creatures;
    for (let i = 0; i < list.length; i++) if (list[i].id === selectedId) return list[i];
    return null;
  }

  function updateChips() {
    const t = frame.tick;
    const active = catastrophes.filter((e) => e.type !== 'cataclysm' ? t >= e.tick && t < eventEnd(e, Infinity) : t >= e.tick && t < e.tick + SCAR_TICKS);
    const key = `${frame.temperature.toFixed(1)}|${active.map((e) => `${e.tick}:${e.duration ? Math.round(((t - e.tick) / e.duration) * 50) : 0}`)}`;
    if (key === chipKey) return;
    chipKey = key;
    const cool = frame.temperature < scenario.temperature.base;
    let html = `<span class="chip" style="--c:${cool ? theme.cold : theme.warm}"><i></i>${frame.temperature.toFixed(1)}°</span>`;
    for (const e of active) {
      const bar = e.duration ? `<b style="width:${(((t - e.tick) / e.duration) * 100).toFixed(1)}%"></b>` : '';
      html += `<span class="chip" style="--c:${eventColor(e, theme)}"><i></i>${eventLabel(e)}${bar}</span>`;
    }
    chipsEl.innerHTML = html;
  }

  function draw() {
    if (!scenario || !theme) return;
    const W = scenario.world.width;
    const H = scenario.world.height;
    const sel = selected();
    const tx = sel ? sel.x : W / 2;
    const ty = sel ? sel.y : H / 2;
    const tz = sel ? FOLLOW_ZOOM : 1;
    const ex = sel ? wrapDelta(tx - cam.x, W) : tx - cam.x;
    const ey = sel ? wrapDelta(ty - cam.y, H) : ty - cam.y;
    const ez = tz - cam.zoom;
    const moving = Math.abs(ex) > 0.3 || Math.abs(ey) > 0.3 || Math.abs(ez) > 0.004;
    if (!dirty && !moving) return;
    dirty = false;
    if (moving) {
      cam.x += ex * 0.18;
      cam.y += ey * 0.18;
      cam.zoom += ez * 0.18;
    } else {
      cam.x = tx;
      cam.y = ty;
      cam.zoom = tz;
    }

    const { ctx, w, h } = fitCanvas(canvas);
    const k = (w / W) * cam.zoom;
    const halfW = W / 2;
    const halfH = H / 2;
    const temp = frame ? frame.temperature : scenario.temperature.base;
    const off = Math.max(-1, Math.min(1, (temp - scenario.temperature.base) / tempSpan));
    ctx.fillStyle = mixHex(theme.surface, off < 0 ? theme.cold : theme.warm, Math.abs(off) * (theme.dark ? 0.2 : 0.16));
    ctx.fillRect(0, 0, w, h);
    if (!frame) return;
    updateChips();

    const sx = (x) => wrapDelta(x - cam.x, W) * k + w / 2;
    const sy = (y) => wrapDelta(y - cam.y, H) * k + h / 2;
    const tileW = W * k;
    const tileH = H * k;

    for (const e of catastrophes) {
      if (e.type !== 'cataclysm') continue;
      const dt = frame.tick - e.tick;
      if (dt < 0 || dt >= SCAR_TICKS) continue;
      const fade = 1 - dt / SCAR_TICKS;
      const cx = sx(e.x);
      const cy = sy(e.y);
      ctx.beginPath();
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        ctx.moveTo(cx + i * tileW + e.radius * k, cy + j * tileH);
        ctx.arc(cx + i * tileW, cy + j * tileH, e.radius * k, 0, Math.PI * 2);
      }
      ctx.fillStyle = alpha(theme.critical, 0.16 * fade);
      ctx.fill();
      ctx.strokeStyle = alpha(theme.critical, 0.7 * fade);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    const famine = frame.foodRegrowthFactor < 1;
    const food = frame.food;
    const fs = Math.max(1.6, 2.1 * k);
    const fh = fs / 2;
    ctx.beginPath();
    for (let i = 0; i < food.length; i += 2) {
      const x = wrapDelta(food[i] - cam.x, W) * k + w / 2;
      const y = wrapDelta(food[i + 1] - cam.y, H) * k + h / 2;
      if (x < -2 || x > w + 2 || y < -2 || y > h + 2) continue;
      ctx.rect(x - fh, y - fh, fs, fs);
    }
    ctx.fillStyle = alpha(famine ? theme.famine : theme.food, famine ? 0.6 : 0.75);
    ctx.fill();

    const list = frame.creatures;
    const nColors = colorCount();
    const nBuckets = nColors * 3;
    if (buckets.length !== nBuckets) buckets = Array.from({ length: nBuckets }, () => []);
    for (let b = 0; b < nBuckets; b++) buckets[b].length = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const ci = colorMode === 'hue'
        ? Math.min(HUE_BUCKETS - 1, Math.floor((((c.hue % 360) + 360) % 360) / (360 / HUE_BUCKETS)))
        : Math.min(8, speciesIndex(c.species));
      buckets[ci * 3 + (STAGES[c.stage] ?? 1)].push(i);
    }
    const marginX = halfW - 40 / k;
    const marginY = halfH - 40 / k;
    ctx.lineJoin = 'round';
    for (let b = 0; b < nBuckets; b++) {
      const idx = buckets[b];
      if (!idx.length) continue;
      const stage = b % 3;
      ctx.beginPath();
      for (let n = 0; n < idx.length; n++) {
        const c = list[idx[n]];
        const dx = wrapDelta(c.x - cam.x, W);
        const dy = wrapDelta(c.y - cam.y, H);
        // 下限で切り上げない：等倍では成体も下限付近になり、幼体の小ささや size の差が消える。
        const r = MIN_BODY + c.size * BODY_SCALE * k;
        const cos = Math.cos(c.heading) * r;
        const sin = Math.sin(c.heading) * r;
        const x0 = dx * k + w / 2;
        const y0 = dy * k + h / 2;
        const x1 = dx > marginX ? x0 - tileW : dx < -marginX ? x0 + tileW : NaN;
        const y1 = dy > marginY ? y0 - tileH : dy < -marginY ? y0 + tileH : NaN;
        for (let cx = x0, pass = 0; pass < 2; pass++, cx = x1) {
          if (cx !== cx || cx < -30 || cx > w + 30) continue;
          for (let cy = y0, q = 0; q < 2; q++, cy = y1) {
            if (cy !== cy || cy < -30 || cy > h + 30) continue;
            ctx.moveTo(cx + cos * 1.6, cy + sin * 1.6);
            ctx.lineTo(cx - cos * 0.9 - sin * 0.85, cy - sin * 0.9 + cos * 0.85);
            ctx.lineTo(cx - cos * 0.45, cy - sin * 0.45);
            ctx.lineTo(cx - cos * 0.9 + sin * 0.85, cy - sin * 0.9 - cos * 0.85);
            ctx.closePath();
          }
        }
      }
      const color = colorOf(Math.floor(b / 3));
      if (stage === 2) {
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else {
        ctx.globalAlpha = stage === 0 ? 0.6 : 1;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    if (famine) {
      ctx.strokeStyle = alpha(theme.famine, 0.75);
      ctx.lineWidth = 6;
      ctx.strokeRect(0, 0, w, h);
    }

    if (sel) {
      const cx = sx(sel.x);
      const cy = sy(sel.y);
      if (senseRange > 0) {
        ctx.beginPath();
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
          ctx.moveTo(cx + i * tileW + senseRange * k, cy + j * tileH);
          ctx.arc(cx + i * tileW, cy + j * tileH, senseRange * k, 0, Math.PI * 2);
        }
        ctx.fillStyle = alpha(theme.accent, 0.08);
        ctx.fill();
        ctx.strokeStyle = alpha(theme.accent, 0.8);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.arc(cx, cy, (MIN_BODY + sel.size * BODY_SCALE * k) * 1.6 + 5, 0, Math.PI * 2);
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function pick(clientX, clientY) {
    if (!frame) return -1;
    const rect = canvas.getBoundingClientRect();
    const W = scenario.world.width;
    const H = scenario.world.height;
    const k = (rect.width / W) * cam.zoom;
    const px = clientX - rect.left - rect.width / 2;
    const py = clientY - rect.top - rect.height / 2;
    let best = -1;
    let bestD = 18 * 18;
    for (const c of frame.creatures) {
      const dx = wrapDelta(wrapDelta(c.x - cam.x, W) * k - px, W * k);
      const dy = wrapDelta(wrapDelta(c.y - cam.y, H) * k - py, H * k);
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = c.id; }
    }
    return best;
  }

  return {
    setTheme, setScenario, setCatastrophes, draw, pick,
    setFrame(f) { frame = f; dirty = true; },
    setSelection(id, range) { selectedId = id; senseRange = range; dirty = true; },
    setColorMode(mode, indexOf) { colorMode = mode; speciesIndex = indexOf; dirty = true; },
    invalidate() { dirty = true; chipKey = ''; },
  };
}
