import { TRAIT_NAMES, BRAIN_INPUTS, BRAIN_WEIGHT_COUNT } from '../contract/constants.js';

/** @typedef {import('../contract/types.d.ts').Scenario} Scenario */
/** @typedef {import('../contract/types.d.ts').RunFile} RunFile */
/** @typedef {import('../contract/types.d.ts').Replay} Replay */
/** @typedef {import('../contract/types.d.ts').Frame} Frame */
/** @typedef {import('../contract/types.d.ts').StatsSample} StatsSample */
/** @typedef {import('../contract/types.d.ts').SimEvent} SimEvent */

const TAU = Math.PI * 2;

function rnd(a, b, c) {
  let x = (a ^ Math.imul(b + 1, 0x9e3779b1) ^ Math.imul(c + 1, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function gauss(a, b, c) {
  return (rnd(a, b, c) + rnd(a, b, c + 7919) + rnd(a, b, c + 15838) + rnd(a, b, c + 23757) - 2) * 1.7320508;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => { const c = clamp01(v); return c * c * (3 - 2 * c); };
const mod = (v, m) => ((v % m) + m) % m;

function wrapDelta(d, size) {
  return d - size * Math.round(d / size);
}

const SPECIES = [
  { id: 1, parent: 0, born: 0, fade: Infinity, weight: 1, hue: 205 },
  { id: 2, parent: 1, born: 0.1, fade: Infinity, weight: 0.8, hue: 28 },
  { id: 3, parent: 1, born: 0.23, fade: 0.6, weight: 0.65, hue: 125 },
  { id: 4, parent: 2, born: 0.45, fade: Infinity, weight: 0.7, hue: 305 },
  { id: 5, parent: 2, born: 0.7, fade: Infinity, weight: 0.5, hue: 75 },
  { id: 6, parent: 4, born: 0.88, fade: Infinity, weight: 0.45, hue: 255 },
];

const TRAIT_MODEL = {
  size: { init: 1, sd: 0.15, target: 1.4, speciesSpread: 0.6 },
  maxSpeed: { init: 2, sd: 0.4, target: 2.8, speciesSpread: 0.5 },
  senseRange: { init: 60, sd: 15, target: 96, speciesSpread: 0.5 },
  tempOptimum: { init: 0, sd: 2, target: 0, speciesSpread: 0.25 },
  tempTolerance: { init: 8, sd: 1.5, target: 6, speciesSpread: 0.4 },
  reproThreshold: { init: 0.5, sd: 0.08, target: 0.42, speciesSpread: 0.5 },
  mateChoosiness: { init: 0.15, sd: 0.1, target: 0.45, speciesSpread: 0.5 },
  colorHue: { init: 0, sd: 26, target: 0, speciesSpread: 0 },
  diet: { init: 0, sd: 0, target: 0, speciesSpread: 0 },
};

/**
 * @param {Scenario | RunFile} input
 * @param {{ population?: number, food?: number, rate?: number, instant?: boolean, fate?: 'survive' | 'extinct' }} [opts]
 * @returns {Replay}
 */
export function createMockReplay(input, opts = {}) {
  const isRunFile = 'version' in input && 'scenario' in input;
  /** @type {Scenario} */
  const scenario = isRunFile ? input.scenario : input;
  const seed = scenario.seed >>> 0;
  const T = scenario.ticks;
  const W = scenario.world.width;
  const H = scenario.world.height;
  const N = Math.max(8, Math.round(opts.population ?? 420));
  const F = Math.max(0, Math.round(opts.food ?? 1400));
  const rate = opts.rate ?? 5000;
  const fate = opts.fate ?? 'survive';
  const instant = opts.instant || isRunFile;
  const events = scenario.events
    .map((e) => (e.type === 'cataclysm' && (e.x === undefined || e.y === undefined) ? { ...e, x: scenario.world.width / 2, y: scenario.world.height / 2 } : e))
    .sort((a, b) => a.tick - b.tick);
  const doomTick = fate === 'extinct' && events.length ? events[events.length - 1].tick : Infinity;

  const patches = Array.from({ length: 9 }, (_, k) => ({ x: rnd(seed, k, 101) * W, y: rnd(seed, k, 102) * H }));

  const dips = events.map((e) => {
    if (e.type === 'famine') {
      const end = e.tick + e.duration;
      const floor = 0.35 + 0.65 * e.factor;
      return { trough: end, at: (t) => t < e.tick ? 1 : t <= end ? 1 - (1 - floor) * smooth((t - e.tick) / e.duration) : 1 - (1 - floor) * Math.exp(-(t - end) / 2500) };
    }
    if (e.type === 'temperature') {
      const floor = Math.max(0.25, 1 - Math.abs(e.delta) / 20);
      const trough = e.tick + 1500;
      return { trough, at: (t) => t < e.tick ? 1 : t <= trough ? 1 - (1 - floor) * smooth((t - e.tick) / 1500) : 1 - (1 - floor) * Math.exp(-(t - trough) / 4000) };
    }
    return null;
  }).filter(Boolean);
  const troughs = dips.map((d) => d.trough);

  function frac(t) {
    const tt = t < 0 ? 0 : t;
    const p0 = Math.min(0.9, scenario.initialPopulation / N);
    let v = p0 + (0.92 - p0) * (1 - Math.exp(-tt / (0.08 * T)));
    for (const d of dips) v *= d.at(tt);
    if (tt > doomTick) v *= 1 - smooth((tt - doomTick) / 2500);
    return v;
  }

  function temperatureAt(t) {
    const s = scenario.temperature;
    let v = s.base + s.seasonAmplitude * Math.sin((TAU * t) / s.seasonPeriod);
    for (const e of events) {
      if (e.type === 'temperature' && t >= e.tick && (e.duration == null || t < e.tick + e.duration)) v += e.delta;
    }
    return v;
  }

  function adaptedTemperature(t) {
    let v = scenario.temperature.base;
    for (const e of events) {
      if (e.type !== 'temperature' || t < e.tick) continue;
      const rise = 1 - Math.exp(-(t - e.tick) / 4000);
      if (e.duration == null || t < e.tick + e.duration) v += e.delta * rise;
      else v += e.delta * (1 - Math.exp(-e.duration / 4000)) * Math.exp(-(t - e.tick - e.duration) / 4000);
    }
    return v;
  }

  function bottleneck(t) {
    let v = 1;
    for (const e of events) {
      const start = e.type === 'famine' ? e.tick + e.duration * 0.5 : e.tick;
      if (t > start) v *= 1 - 0.55 * Math.exp(-(t - start) / 3500);
    }
    return v;
  }

  function regrowthAt(t) {
    let v = 1;
    for (const e of events) if (e.type === 'famine' && t >= e.tick && t < e.tick + e.duration) v *= e.factor;
    return v;
  }

  function foodLevel(t) {
    let v = 1;
    for (const e of events) {
      if (e.type !== 'famine' || t < e.tick) continue;
      const end = e.tick + e.duration;
      const during = (x) => e.factor + (1 - e.factor) * Math.exp(-(x - e.tick) / 600);
      v *= t <= end ? during(t) : 1 - (1 - during(end)) * Math.exp(-(t - end) / 800);
    }
    return v;
  }

  function pickSpecies(tb, u) {
    const f = Math.max(0, tb) / T;
    let total = 0;
    const w = SPECIES.map((sp) => {
      const v = sp.weight * clamp01((f - sp.born) / 0.06 + (sp.born === 0 ? 1 : 0)) * (1 - clamp01((f - sp.fade) / 0.04));
      total += v;
      return v;
    });
    let acc = 0;
    for (let i = 0; i < SPECIES.length; i++) {
      acc += w[i];
      if (u * total < acc) return SPECIES[i];
    }
    return SPECIES[0];
  }

  const slotU = new Float64Array(N);
  const slotLife = new Int32Array(N);
  const slotPhase = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    slotU[s] = rnd(seed, s, 1);
    slotLife[s] = 500 + Math.floor(900 * rnd(seed, s, 2));
    slotPhase[s] = Math.floor(slotLife[s] * rnd(seed, s, 3));
  }
  /** @type {any[]} */
  const cache = new Array(N).fill(null);

  function creature(s, g) {
    const hit = cache[s];
    if (hit && hit.g === g) return hit;
    const key = s * 4099 + g;
    const L = slotLife[s];
    const birth = g * L - slotPhase[s];
    const tb = Math.max(0, birth);
    const sp = pickSpecies(tb, rnd(seed, key, 11));
    const conv = Math.exp(-tb / (0.3 * T));
    const sdScale = (0.2 + 0.8 * conv) * bottleneck(tb);
    const progress = 1 - Math.exp(-tb / (0.2 * T));
    const traits = {};
    TRAIT_NAMES.forEach((name, i) => {
      const m = TRAIT_MODEL[name];
      let mean = m.init + (m.target - m.init) * progress + gauss(seed, sp.id * 31 + i, 5) * m.speciesSpread * m.sd;
      if (name === 'tempOptimum') mean += adaptedTemperature(tb);
      if (name === 'colorHue') mean += sp.hue;
      let v = mean + m.sd * sdScale * gauss(seed, key, 20 + i);
      if (name === 'colorHue') v = mod(v, 360);
      else if (name !== 'tempOptimum') v = Math.max(m.init * 0.2, v);
      traits[name] = v;
    });
    const skill = 0.9 * (1 - Math.exp(-tb / (0.25 * T)));
    const hx = rnd(seed, key, 12) * W;
    const hy = rnd(seed, key, 13) * H;
    const p = patches[Math.floor(rnd(seed, key, 14) * patches.length)];
    const pull = skill * (0.6 + 0.4 * rnd(seed, key, 15));
    const R = (150 - 115 * skill) * (0.6 + 0.8 * rnd(seed, key, 16));
    const rec = {
      g, id: g * N + s + 1, s, L, birth, species: sp.id, traits, skill,
      cx: hx + wrapDelta(p.x - hx, W) * pull,
      cy: hy + wrapDelta(p.y - hy, H) * pull,
      R,
      w: (traits.maxSpeed * 0.35) / R * (rnd(seed, key, 17) < 0.5 ? -1 : 1),
      a: rnd(seed, key, 18) * TAU, b: rnd(seed, key, 19) * TAU, c: rnd(seed, key, 9) * TAU,
      x: 0, y: 0, heading: 0,
    };
    cache[s] = rec;
    return rec;
  }

  function place(rec, t) {
    const q = rec.w * (t - rec.birth);
    const { R, a, b, c } = rec;
    rec.x = mod(rec.cx + R * (Math.cos(q + a) + 0.45 * Math.cos(2.3 * q + b)), W);
    rec.y = mod(rec.cy + R * (Math.sin(q + a) + 0.45 * Math.sin(-1.7 * q + c)), H);
    const dx = -Math.sin(q + a) - 0.45 * 2.3 * Math.sin(2.3 * q + b);
    const dy = Math.cos(q + a) - 0.45 * 1.7 * Math.cos(-1.7 * q + c);
    rec.heading = Math.atan2(dy * rec.w, dx * rec.w);
  }

  const genAt = (s, t) => Math.floor((t + slotPhase[s]) / slotLife[s]);

  const cataclysms = events.filter((e) => e.type === 'cataclysm').map((e, i) => ({ e, i, hit: new Int8Array(N).fill(-1) }));

  function inBlast(e, x, y) {
    return Math.hypot(wrapDelta(x - e.x, W), wrapDelta(y - e.y, H)) <= e.radius;
  }

  function blasted(c, s) {
    if (c.hit[s] >= 0) return c.hit[s] === 1;
    const g = genAt(s, c.e.tick);
    const saved = cache[s];
    const rec = creature(s, g);
    place(rec, c.e.tick);
    const hit = inBlast(c.e, rec.x, rec.y);
    cache[s] = saved;
    c.hit[s] = hit ? 1 : 0;
    return hit;
  }

  const birthFracG = new Int32Array(N).fill(-1);
  const birthFrac = new Float64Array(N);
  let fracNowTick = -1;
  let fracNow = 0;

  function alive(s, g, t) {
    if (t !== fracNowTick) { fracNowTick = t; fracNow = frac(t); }
    const u = slotU[s];
    if (u >= fracNow) return false;
    const birth = g * slotLife[s] - slotPhase[s];
    if (birthFracG[s] !== g) { birthFracG[s] = g; birthFrac[s] = frac(birth); }
    if (u >= birthFrac[s]) return false;
    for (const tr of troughs) if (tr > birth && tr < t && u >= frac(tr)) return false;
    for (const c of cataclysms) {
      const tc = c.e.tick;
      if (t < tc) continue;
      const gc = genAt(s, tc);
      if (g === gc) { if (blasted(c, s)) return false; }
      else if (g > gc && birth < tc + 400 + 5000 * rnd(seed, s, 40 + c.i) && blasted(c, s)) return false;
    }
    return true;
  }

  function energyOf(rec, t) {
    const v = 0.6 + 0.28 * Math.sin((t - rec.birth) * 0.021 + rec.a) - 0.45 * (1 - foodLevel(t)) + 0.15 * rec.skill;
    return v < 0.05 ? 0.05 : v > 1 ? 1 : v;
  }

  /** @returns {Frame} */
  function buildFrame(t) {
    const creatures = [];
    for (let s = 0; s < N; s++) {
      const g = genAt(s, t);
      if (!alive(s, g, t)) continue;
      const rec = creature(s, g);
      place(rec, t);
      const age = t - rec.birth;
      const rel = age / rec.L;
      creatures.push({
        id: rec.id, x: rec.x, y: rec.y, heading: rec.heading,
        size: rec.traits.size * (rel < 0.15 ? 0.5 + (rel / 0.15) * 0.5 : 1),
        energy: energyOf(rec, t), age,
        stage: rel < 0.15 ? 'juvenile' : rel > 0.8 ? 'elder' : 'adult',
        species: rec.species, hue: rec.traits.colorHue, diet: 0,
      });
    }
    const level = 0.85 * foodLevel(t);
    const food = new Float32Array(F * 2);
    let n = 0;
    for (let f = 0; f < F; f++) {
      const cyc = 300 + Math.floor(600 * rnd(seed, f, 201));
      const g = Math.floor((t + Math.floor(cyc * rnd(seed, f, 202))) / cyc);
      const key = f * 8191 + g;
      if (rnd(seed, key, 203) >= level) continue;
      let x; let y;
      if (rnd(seed, key, 204) < 0.25) {
        x = rnd(seed, key, 205) * W;
        y = rnd(seed, key, 206) * H;
      } else {
        const p = patches[Math.floor(rnd(seed, key, 207) * patches.length)];
        x = mod(p.x + gauss(seed, key, 208) * 85, W);
        y = mod(p.y + gauss(seed, key, 209) * 85, H);
      }
      let gone = false;
      for (const c of cataclysms) {
        const dt = t - c.e.tick;
        if (dt >= 0 && dt < 300 + 2200 * rnd(seed, f, 210 + c.i) && inBlast(c.e, x, y)) gone = true;
      }
      if (gone) continue;
      food[n++] = x;
      food[n++] = y;
    }
    return { tick: t, temperature: temperatureAt(t), foodRegrowthFactor: regrowthAt(t), food: food.subarray(0, n), creatures };
  }

  /** @type {StatsSample[]} */
  const stats = [];
  /** @type {SimEvent[]} */
  const simEvents = [];
  const prevIds = new Int32Array(N).fill(-1);
  const seenSpecies = new Set([1]);
  const liveSpecies = new Set();
  const pending = [];
  for (const e of events) {
    pending.push({ tick: e.tick, type: 'catastrophe', spec: e });
    if (e.type !== 'cataclysm' && e.duration != null) pending.push({ tick: e.tick + e.duration, type: 'catastropheEnd', spec: e });
  }
  pending.sort((a, b) => a.tick - b.tick);
  let nextStatsTick = 0;
  let extinctAt = -1;

  function countKilled(e) {
    if (e.type !== 'cataclysm') return 0;
    const c = cataclysms.find((k) => k.e === e);
    let n = 0;
    for (let s = 0; s < N; s++) {
      const g = genAt(s, e.tick - 1);
      if (alive(s, g, e.tick - 1) && g === genAt(s, e.tick) && blasted(c, s)) n++;
    }
    return n;
  }

  function sampleAt(t) {
    while (pending.length && pending[0].tick <= t) {
      const p = pending.shift();
      simEvents.push(p.type === 'catastrophe' ? { ...p, killed: countKilled(p.spec) } : p);
    }
    const sum = new Float64Array(TRAIT_NAMES.length);
    const sq = new Float64Array(TRAIT_NAMES.length);
    /** @type {Record<number, number>} */
    const species = {};
    let pop = 0; let births = 0; let deaths = 0; let hueX = 0; let hueY = 0;
    for (let s = 0; s < N; s++) {
      const g = genAt(s, t);
      const id = alive(s, g, t) ? g * N + s + 1 : -1;
      if (id !== prevIds[s]) {
        if (prevIds[s] !== -1) deaths++;
        if (id !== -1 && t > 0) births++;
        prevIds[s] = id;
      }
      if (id === -1) continue;
      const rec = creature(s, g);
      pop++;
      species[rec.species] = (species[rec.species] || 0) + 1;
      for (let i = 0; i < TRAIT_NAMES.length; i++) {
        const v = rec.traits[TRAIT_NAMES[i]];
        sum[i] += v;
        sq[i] += v * v;
      }
      hueX += Math.cos((rec.traits.colorHue * TAU) / 360);
      hueY += Math.sin((rec.traits.colorHue * TAU) / 360);
    }
    const traits = {};
    let div = 0;
    TRAIT_NAMES.forEach((name, i) => {
      const mean = pop ? sum[i] / pop : 0;
      let sd = pop ? Math.sqrt(Math.max(0, sq[i] / pop - mean * mean)) : 0;
      if (name === 'colorHue' && pop) {
        const r = Math.hypot(hueX, hueY) / pop;
        sd = Math.min(104, (Math.sqrt(-2 * Math.log(Math.max(r, 1e-6))) * 360) / TAU);
      }
      traits[name] = { mean: name === 'colorHue' && pop ? mod((Math.atan2(hueY, hueX) * 360) / TAU, 360) : mean, sd };
      const sd0 = TRAIT_MODEL[name].sd;
      if (sd0 > 0 && name !== 'colorHue') div += (sd / sd0) ** 2;
    });
    stats.push({
      tick: t, population: pop, births, deaths, temperature: temperatureAt(t),
      foodCount: Math.round(F * 0.85 * foodLevel(t)), traits, diversity: Math.sqrt(2 * div), species,
    });
    for (const k of Object.keys(species)) {
      const id = Number(k);
      if (!seenSpecies.has(id)) {
        seenSpecies.add(id);
        simEvents.push({ tick: t, type: 'speciation', species: id, parent: SPECIES.find((sp) => sp.id === id).parent });
      }
      liveSpecies.add(id);
    }
    for (const id of [...liveSpecies]) {
      if (!species[id]) {
        liveSpecies.delete(id);
        simEvents.push({ tick: t, type: 'speciesExtinct', species: id });
      }
    }
    if (pop === 0 && t >= scenario.warmupTicks) {
      extinctAt = t;
      simEvents.push({ tick: t, type: 'extinction' });
    }
  }

  let computedUntil = -1;
  let done = false;
  const listeners = new Set();

  function advanceTo(target) {
    const goal = Math.min(T, Math.floor(target));
    while (nextStatsTick <= goal && extinctAt < 0) {
      sampleAt(nextStatsTick);
      nextStatsTick += scenario.statsInterval;
    }
    computedUntil = extinctAt >= 0 ? T : goal;
    done = computedUntil >= T;
  }

  let timer = 0;
  if (instant) {
    advanceTo(isRunFile ? Math.min(T, input.computedUntil) : T);
    done = true;
  } else {
    advanceTo(0);
    let last = performance.now();
    let pos = 0;
    timer = setInterval(() => {
      const now = performance.now();
      pos += ((now - last) / 1000) * rate;
      last = now;
      advanceTo(pos);
      if (done) clearInterval(timer);
      for (const cb of listeners) cb(computedUntil);
    }, 40);
  }

  function checkTick(tick) {
    if (!Number.isInteger(tick) || tick < 0 || tick > computedUntil) {
      throw new RangeError(`tick ${tick} は計算済みの範囲（0..${computedUntil}）の外`);
    }
  }

  return {
    scenario,
    totalTicks: T,
    get computedUntil() { return computedUntil; },
    get done() { return done; },
    onProgress(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async frameAt(tick) {
      checkTick(tick);
      return buildFrame(extinctAt >= 0 ? Math.min(tick, extinctAt) : tick);
    },
    async inspect(tick, id) {
      checkTick(tick);
      if (extinctAt >= 0 && tick > extinctAt) return null;
      const s = (id - 1) % N;
      const g = (id - 1 - s) / N;
      if (s < 0 || g !== genAt(s, tick) || !alive(s, g, tick)) return null;
      const rec = creature(s, g);
      place(rec, tick);
      const key = s * 4099 + g;
      const conv = Math.exp(-Math.max(0, rec.birth) / (0.3 * T));
      const brain = Array.from({ length: BRAIN_WEIGHT_COUNT }, (_, i) =>
        gauss(seed, rec.species * 97 + i, 60) * 0.7 * (1 - conv * 0.7) + gauss(seed, key, 300 + i) * (0.25 + 0.6 * conv));
      const age = tick - rec.birth;
      const wave = (k, f) => Math.sin(age * f + rec.a * (k + 1));
      const energy = energyOf(rec, tick);
      const stress = Math.min(1, Math.abs(temperatureAt(tick) - rec.traits.tempOptimum) / rec.traits.tempTolerance);
      const brainInputs = BRAIN_INPUTS.map((name, k) => {
        if (name === 'energy') return energy;
        if (name === 'tempStress') return stress;
        if (name.endsWith('Angle')) return wave(k, 0.05) * (1 - rec.skill * 0.7);
        if (name.endsWith('Dist')) return clamp01(0.5 + 0.5 * wave(k, 0.03) - rec.skill * 0.3);
        return wave(k, 0.011);
      });
      const parent = (c) => {
        const ps = Math.floor(rnd(seed, key, c) * N);
        return Math.max(0, genAt(ps, rec.birth - 1)) * N + ps + 1;
      };
      return {
        id, genome: { traits: { ...rec.traits }, brain },
        generation: 1 + Math.floor(Math.max(0, rec.birth) / 900),
        parents: rec.birth <= 0 ? null : [parent(70), parent(71)],
        children: Math.floor(rnd(seed, key, 72) * 5 * clamp01((age / rec.L - 0.15) / 0.85)),
        species: rec.species,
        brainInputs,
        brainOutputs: [Math.tanh(brainInputs[0] * 2.2), 1 / (1 + Math.exp(-(2 - 3 * brainInputs[1])))],
      };
    },
    stats: () => stats,
    events: () => simEvents,
    save() {
      /** @type {RunFile} */
      const file = { version: 1, scenario, computedUntil, keyframes: [], stats, events: simEvents, finalHash: done ? 'mock' : null };
      return new Blob([JSON.stringify(file)], { type: 'application/json' });
    },
    dispose() {
      clearInterval(timer);
      listeners.clear();
    },
  };
}

export const createReplay = createMockReplay;
