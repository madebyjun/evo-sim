import { readTheme, onThemeChange } from './theme.js';
import { createWorld } from './world.js';
import { createTimeline } from './timeline.js';
import { createInspector } from './inspector.js';
import { createEventsPanel } from './events-panel.js';
import { createBatchPanel } from './batch.js';

/** @typedef {import('../contract/types.d.ts').Replay} Replay */
/** @typedef {import('../contract/types.d.ts').Frame} Frame */
/** @typedef {import('../contract/types.d.ts').CreatureDetail} CreatureDetail */

const params = new URLSearchParams(location.search);
const useMock = params.has('mock');
const $ = (id) => document.getElementById(id);

const S = {
  /** @type {Replay} */ replay: null,
  /** @type {Frame} */ frame: null,
  /** @type {CreatureDetail} */ detail: null,
  epoch: 0,
  tick: 0,
  playing: params.get('play') !== '0',
  speed: Number(params.get('speed')) || 4,
  inflight: false,
  blocked: false,
  frameError: false,
  seekTo: -1,
  selectedId: -1,
  inspecting: false,
  colorMode: 'hue',
  tab: 'events',
  speciesOrder: [],
  slotOf: new Map(),
  slotOwner: new Array(8).fill(-1),
  lastSeen: new Map(),
  scanned: 0,
  dataDirty: true,
  perf: { draw: [], frame: [], fps: 0 },
};
window.__viewer = S;

let theme = readTheme();
const world = createWorld($('world'), $('chips'));
const timeline = createTimeline($('timeline'), {
  onSeek: (t) => seek(t),
  onTogglePlay: () => setPlaying(!S.playing),
  onSpeed: (s) => { S.speed = s; },
});
const inspector = createInspector($('panel-creature'), { onSelect: (id) => select(id) });
const eventsPanel = createEventsPanel($('panel-events'), { onSeek: (t) => seek(t) });
const batchPanel = createBatchPanel($('panel-batch'), { onOpenSeed: (scenario) => open(scenario, `seed ${scenario.seed}`) });

function applyTheme() {
  theme = readTheme();
  world.setTheme(theme);
  world.invalidate();
  timeline.setTheme(theme);
  inspector.setTheme(theme);
  eventsPanel.setTheme(theme);
  refreshInspector();
}
onThemeChange(applyTheme);

const speciesIndex = (id) => S.slotOf.get(Number(id)) ?? 8;
const speciesColor = (id) => {
  const i = speciesIndex(id);
  return i < 8 ? theme.series[i] : theme.other;
};

function notice(text) {
  $('notice').hidden = !text;
  $('notice').textContent = text || '';
}

function layout() {
  const stage = $('stage');
  const sc = S.replay ? S.replay.scenario.world : { width: 16, height: 10 };
  const aspect = sc.width / sc.height;
  const w = Math.floor(Math.min(stage.clientHeight * aspect, stage.clientWidth * 0.66));
  $('world-wrap').style.width = `${w}px`;
  $('world-wrap').style.height = `${Math.floor(w / aspect)}px`;
  world.invalidate();
}
new ResizeObserver(layout).observe($('stage'));

async function loadFactory() {
  if (useMock) {
    const { createMockReplay } = await import('./mock-replay.js');
    const num = (k) => (params.has(k) ? Number(params.get(k)) : undefined);
    return (input) => createMockReplay(input, {
      population: num('pop'), food: num('food'), rate: num('rate'),
      instant: params.has('instant'), fate: params.get('fate') === 'extinct' ? 'extinct' : 'survive',
    });
  }
  let mod;
  try {
    mod = await import('../replay/index.js');
  } catch (err) {
    throw new Error(`src/replay/index.js を読み込めません（${err.message}）\n記録・再生（B）がまだ無い場合は ?mock を付けて開いてください`);
  }
  if (typeof mod.createReplay !== 'function') throw new Error('src/replay/index.js が createReplay を公開していません');
  return (input) => mod.createReplay(input, params.get('sim') === 'stub' ? { sim: 'stub' } : undefined);
}
let factory = null;

async function open(input, name) {
  try {
    factory ??= await loadFactory();
    const next = factory(input);
    if (S.replay) S.replay.dispose();
    S.epoch++;
    S.replay = next;
  } catch (err) {
    notice(err.message);
    return;
  }
  notice('');
  const r = S.replay;
  Object.assign(S, { frame: null, detail: null, tick: 0, inflight: false, blocked: false, seekTo: Math.min(Number(params.get('t')) || 0, Math.max(0, r.computedUntil)), selectedId: -1, speciesOrder: [], slotOf: new Map(), slotOwner: new Array(8).fill(-1), lastSeen: new Map(), scanned: 0, dataDirty: true });
  $('run-name').textContent = `seed ${r.scenario.seed}`;
  $('run-name').title = name;
  world.setScenario(r.scenario);
  world.setSelection(-1, 0);
  timeline.setScenario(r.scenario, r.totalTicks);
  timeline.setSpeed(S.speed);
  inspector.update(-1, null, null, null, '');
  layout();
  r.onProgress(() => { S.dataDirty = true; if (!S.replay.done || !S.frame) S.blocked = false; });
}

function syncData() {
  const r = S.replay;
  const stats = r.stats();
  for (; S.scanned < stats.length; S.scanned++) claimSlots(stats[S.scanned]);
  timeline.setData(stats, r.events(), r.computedUntil, S.speciesOrder, speciesIndex);
  eventsPanel.update(r.events(), speciesColor, S.tick, S.speciesOrder.length);
  world.setCatastrophes(r.events().filter((e) => e.type === 'catastrophe').map((e) => e.spec));
}

// 初出順に 8 色を配って残りを「他」に畳まない：本物の sim は短命な種を数十個出すので、ほとんどが灰色になる。
function claimSlots(sample) {
  for (const k of Object.keys(sample.species)) {
    const id = Number(k);
    const n = sample.species[k];
    if (n > 0 && S.slotOf.has(id)) S.lastSeen.set(id, sample.tick);
  }
  for (const k of Object.keys(sample.species)) {
    const id = Number(k);
    const n = sample.species[k];
    if (S.slotOf.has(id) || n < 3 || n < sample.population * 0.08) continue;
    let slot = S.slotOwner.indexOf(-1);
    if (slot < 0) {
      let oldest = sample.tick;
      S.slotOwner.forEach((owner, i) => {
        const seen = S.lastSeen.get(owner);
        if (seen < oldest) { oldest = seen; slot = i; }
      });
    }
    if (slot < 0) continue;
    S.slotOwner[slot] = id;
    S.slotOf.set(id, slot);
    S.lastSeen.set(id, sample.tick);
    S.speciesOrder.push(id);
  }
}

function setPlaying(v) {
  if (v && S.replay && S.replay.done && S.tick >= S.replay.computedUntil) seek(0);
  S.playing = v;
}

function seek(t) {
  if (!S.replay) return;
  S.blocked = false;
  S.seekTo = Math.max(0, Math.min(Math.round(t), S.replay.computedUntil));
}

function setTab(tab) {
  S.tab = tab;
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  for (const k of ['events', 'creature', 'batch']) $(`panel-${k}`).hidden = k !== tab;
  if (tab === 'batch') batchPanel.render();
  if (tab === 'creature') refreshInspector();
}

function select(id) {
  S.selectedId = id;
  S.detail = null;
  world.setSelection(id, 0);
  if (id >= 0) setTab('creature');
  refreshInspector();
  requestInspect();
}

function refreshInspector() {
  if (S.tab !== 'creature') return;
  const view = S.frame && S.selectedId >= 0 ? S.frame.creatures.find((c) => c.id === S.selectedId) || null : null;
  const d = S.detail && S.detail.id === S.selectedId ? S.detail : null;
  inspector.update(S.selectedId, d, view, timeline.sampleAt(S.tick), d ? speciesColor(d.species) : '');
}

function requestInspect() {
  if (S.selectedId < 0 || !S.frame || S.inspecting) return;
  const epoch = S.epoch;
  const id = S.selectedId;
  S.inspecting = true;
  // 表示中の tick 以外で inspect しない：B の再生用 sim が別 tick へ飛び、連番再生がキーフレームからやり直しになる。
  S.replay.inspect(S.tick, id).then((detail) => {
    S.inspecting = false;
    if (epoch !== S.epoch || id !== S.selectedId) return;
    if (detail) {
      S.detail = detail;
      world.setSelection(id, detail.genome.traits.senseRange);
    }
    refreshInspector();
  }, (err) => {
    S.inspecting = false;
    console.error(err);
  });
}

function request(t) {
  const epoch = S.epoch;
  const t0 = performance.now();
  S.inflight = true;
  S.replay.frameAt(t).then((frame) => {
    if (epoch !== S.epoch) return;
    S.inflight = false;
    if (S.frameError) { S.frameError = false; notice(''); }
    S.blocked = false;
    pushPerf(S.perf.frame, performance.now() - t0);
    S.frame = frame;
    // frame.tick を現在位置にしない：B は絶滅後の tick に絶滅時点の Frame を返すので、再生が終端に届かなくなる。
    S.tick = t;
    world.setFrame(frame);
    timeline.setPlayhead(t);
    eventsPanel.update(S.replay.events(), speciesColor, S.tick, S.speciesOrder.length);
    refreshInspector();
    requestInspect();
  }, (err) => {
    if (epoch !== S.epoch) return;
    S.inflight = false;
    S.blocked = true;
    S.frameError = true;
    S.seekTo = S.frame ? -1 : t;
    notice(`frameAt(${t}) に失敗: ${err.message}`);
  });
}

function pushPerf(arr, v) {
  arr.push(v);
  if (arr.length > 240) arr.shift();
}

let lastRaf = 0;
let playShown = '';
function loop(now) {
  requestAnimationFrame(loop);
  if (lastRaf) S.perf.fps += (1000 / (now - lastRaf) - S.perf.fps) * 0.05;
  lastRaf = now;
  const r = S.replay;
  if (!r) return;
  let waiting = false;
  if (!S.inflight && !S.blocked) {
    if (S.seekTo >= 0) {
      const t = Math.min(S.seekTo, r.computedUntil);
      S.seekTo = -1;
      if (t >= 0 && (!S.frame || t !== S.tick)) request(t);
    } else if (S.playing && S.frame) {
      const limit = Math.min(r.computedUntil, r.totalTicks);
      if (S.tick < limit) request(Math.min(limit, S.tick + S.speed));
      else if (r.done) S.playing = false;
      else waiting = true;
    } else if (!S.frame && r.computedUntil >= 0) {
      request(0);
    }
  }
  const key = `${S.playing}|${waiting}`;
  if (key !== playShown) {
    playShown = key;
    timeline.setPlayState(S.playing, waiting);
  }
  if (S.dataDirty) {
    S.dataDirty = false;
    syncData();
  }
  const t0 = performance.now();
  world.draw();
  timeline.draw();
  pushPerf(S.perf.draw, performance.now() - t0);
}

$('world').addEventListener('click', (ev) => select(world.pick(ev.clientX, ev.clientY)));
$('tabs').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-tab]');
  if (b) setTab(b.dataset.tab);
});
$('color-mode').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-mode]');
  if (!b) return;
  S.colorMode = b.dataset.mode;
  for (const el of $('color-mode').children) el.setAttribute('aria-pressed', String(el === b));
  world.setColorMode(S.colorMode, speciesIndex);
});
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (err) {
    notice(`${file.name} を JSON として読めません: ${err.message}`);
    return;
  }
  if (Array.isArray(data.runs)) {
    batchPanel.set(data);
    setTab('batch');
  } else if ((data.version && data.scenario) || (data.world && data.ticks)) {
    open(data, file.name);
  } else {
    notice(`${file.name} は Scenario / RunFile / BatchResult のどれでもありません`);
  }
});
$('save').addEventListener('click', () => {
  if (!S.replay) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(S.replay.save());
  a.download = `run-seed${S.replay.scenario.seed}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
addEventListener('keydown', (ev) => {
  if (ev.target.closest('select, input') || ev.metaKey || ev.ctrlKey) return;
  const speeds = timeline.speeds;
  const stepSpeed = (d) => {
    const i = Math.max(0, Math.min(speeds.length - 1, speeds.indexOf(S.speed) + d));
    S.speed = speeds[i];
    timeline.setSpeed(S.speed);
  };
  if (ev.key === ' ') setPlaying(!S.playing);
  else if (ev.key === 'ArrowRight') { S.playing = false; seek(S.tick + (ev.shiftKey ? 100 : 1)); }
  else if (ev.key === 'ArrowLeft') { S.playing = false; seek(S.tick - (ev.shiftKey ? 100 : 1)); }
  else if (ev.key === ']') stepSpeed(1);
  else if (ev.key === '[') stepSpeed(-1);
  else if (ev.key === 'Escape') select(-1);
  else return;
  ev.preventDefault();
});

applyTheme();
world.setColorMode('hue', speciesIndex);
layout();
requestAnimationFrame(loop);

(async () => {
  const path = params.get('scenario') || 'scenarios/default.json';
  let scenario;
  try {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    scenario = await res.json();
  } catch (err) {
    notice(`${path} を読み込めません: ${err.message}`);
    return;
  }
  if (params.has('seed')) scenario.seed = Number(params.get('seed')) >>> 0;
  await open(scenario, `${path.split('/').pop().replace(/\.json$/, '')} · seed ${scenario.seed}`);
  if (useMock) {
    try {
      const res = await fetch(new URL('./sample-batch.json', import.meta.url));
      if (res.ok) batchPanel.set(await res.json());
    } catch (err) {
      console.warn(err);
    }
  }
})();
