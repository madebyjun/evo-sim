import { TRAIT_NAMES, BRAIN_INPUTS, BRAIN_OUTPUTS, BRAIN_WEIGHT_COUNT } from '../contract/constants.js';

const TRAIT_INIT = {
  size: [1, 0.15], maxSpeed: [2, 0.3], senseRange: [60, 10], tempOptimum: [20, 3], tempTolerance: [8, 1.5],
  reproThreshold: [0.6, 0.08], mateChoosiness: [0.5, 0.15], colorHue: [180, 60], diet: [0, 0],
};
const POSITIVE = ['size', 'maxSpeed', 'senseRange', 'tempTolerance'];
const CAPACITY = 250;
const FOOD_CAP = 400;
const ADULT_AGE = 200;
const ELDER_AGE = 3000;
const TAU = Math.PI * 2;

const wrap = (v, m) => ((v % m) + m) % m;

export function createSim(scenario) {
  const { width, height } = scenario.world;
  let st;

  const rand = () => {
    st.s = (st.s + 0x6d2b79f5) >>> 0;
    let t = st.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => (rand() + rand() + rand() + rand() - 2) * 1.7320508;

  const fixTraits = (traits) => {
    for (const k of POSITIVE) traits[k] = Math.max(0.1, traits[k]);
    traits.colorHue = wrap(traits.colorHue, 360);
    return traits;
  };
  const randomGenome = () => {
    const traits = {};
    for (const k of TRAIT_NAMES) traits[k] = TRAIT_INIT[k][0] + TRAIT_INIT[k][1] * gauss();
    const brain = [];
    for (let i = 0; i < BRAIN_WEIGHT_COUNT; i++) brain.push(gauss() * 0.5);
    return { traits: fixTraits(traits), brain };
  };
  const childGenome = (a, b) => {
    const traits = {};
    for (const k of TRAIT_NAMES) traits[k] = (rand() < 0.5 ? a : b).traits[k] + TRAIT_INIT[k][1] * 0.05 * gauss();
    const brain = [];
    for (let i = 0; i < BRAIN_WEIGHT_COUNT; i++) brain.push((rand() < 0.5 ? a : b).brain[i] + 0.02 * gauss());
    return { traits: fixTraits(traits), brain };
  };
  const spawn = (x, y, genome, generation, parents) => ({
    id: st.nextId++, x, y, heading: rand() * TAU, energy: 0.5, age: 0, generation, parents, children: 0, genome,
    inputs: BRAIN_INPUTS.map(() => 0), outputs: BRAIN_OUTPUTS.map(() => 0),
  });
  const spawnRandom = () => spawn(rand() * width, rand() * height, randomGenome(), 0, null);

  const temperature = () => {
    const t = scenario.temperature;
    let v = t.base + t.seasonAmplitude * Math.sin((TAU * st.tick) / t.seasonPeriod);
    for (const a of st.active) if (a.spec.type === 'temperature') v += a.spec.delta;
    return v;
  };
  const foodFactor = () => {
    let f = 1;
    for (const a of st.active) if (a.spec.type === 'famine') f *= a.spec.factor;
    return f;
  };
  const torusDist = (x1, y1, x2, y2) => {
    let dx = Math.abs(x1 - x2);
    let dy = Math.abs(y1 - y2);
    if (dx > width / 2) dx = width - dx;
    if (dy > height / 2) dy = height - dy;
    return Math.hypot(dx, dy);
  };

  const trigger = (spec, out) => {
    let killed = 0;
    if (spec.type === 'cataclysm') {
      if (spec.x === undefined || spec.y === undefined) spec = { ...spec, x: width / 2, y: height / 2 };
      const before = st.creatures.length;
      st.creatures = st.creatures.filter((c) => torusDist(c.x, c.y, spec.x, spec.y) > spec.radius);
      killed = before - st.creatures.length;
      st.deaths += killed;
      const food = [];
      for (let i = 0; i < st.food.length; i += 2) {
        if (torusDist(st.food[i], st.food[i + 1], spec.x, spec.y) > spec.radius) food.push(st.food[i], st.food[i + 1]);
      }
      st.food = food;
    } else {
      st.active.push({ spec, until: spec.duration == null ? null : st.tick + spec.duration });
    }
    out.push({ tick: st.tick, type: 'catastrophe', spec, killed });
  };
  const randomSpec = (types) => {
    const type = types[Math.floor(rand() * types.length)];
    const duration = 500 + Math.floor(rand() * 1500);
    if (type === 'temperature') return { tick: st.tick, type, delta: (rand() - 0.5) * 16, duration };
    if (type === 'famine') return { tick: st.tick, type, factor: 0.1 + rand() * 0.4, duration };
    return { tick: st.tick, type, x: rand() * width, y: rand() * height, radius: 100 + rand() * 300 };
  };

  const init = () => {
    st = { s: scenario.seed >>> 0, tick: 0, nextId: 1, births: 0, deaths: 0, extinct: false, creatures: [], food: [], active: [] };
    for (let i = 0; i < scenario.initialPopulation; i++) st.creatures.push(spawnRandom());
    for (let i = 0; i < FOOD_CAP / 2; i++) st.food.push(rand() * width, rand() * height);
  };

  const step = () => {
    if (st.extinct) return [];
    st.tick++;
    const out = [];

    st.active = st.active.filter((a) => {
      if (a.until !== st.tick) return true;
      out.push({ tick: st.tick, type: 'catastropheEnd', spec: a.spec });
      return false;
    });
    for (const spec of scenario.events) if (spec.tick === st.tick) trigger(spec, out);
    const re = scenario.randomEvents;
    if (re && re.types.length && rand() < re.ratePerTick) trigger(randomSpec(re.types), out);

    const temp = temperature();
    const factor = foodFactor();
    const all = st.creatures;
    const n = all.length;
    const survivors = [];
    const born = [];
    for (const c of all) {
      const tr = c.genome.traits;
      const turn = rand() * 2 - 1;
      const throttle = rand();
      const stress = Math.min(1, Math.abs(temp - tr.tempOptimum) / tr.tempTolerance);
      c.age++;
      c.heading = wrap(c.heading + turn * 0.3, TAU);
      c.x = wrap(c.x + Math.cos(c.heading) * throttle * tr.maxSpeed, width);
      c.y = wrap(c.y + Math.sin(c.heading) * throttle * tr.maxSpeed, height);
      c.energy = Math.min(1, Math.max(0, c.energy + (rand() - 0.5) * 0.02));
      c.inputs = [0, 1, 0, 1, 0, 1, 1, 0, c.energy, stress];
      c.outputs = [turn, throttle];
      if (rand() < 0.001 + 0.001 * stress + (c.age > ELDER_AGE ? 0.002 : 0)) {
        st.deaths++;
        continue;
      }
      survivors.push(c);
      if (c.age >= ADULT_AGE && rand() < 0.004 * factor * Math.max(0, 1 - n / CAPACITY)) {
        const mate = all[Math.floor(rand() * n)];
        if (mate !== c) {
          born.push(spawn(c.x, c.y, childGenome(c.genome, mate.genome), Math.max(c.generation, mate.generation) + 1, [c.id, mate.id]));
          c.children++;
          mate.children++;
          st.births++;
        }
      }
    }
    st.creatures = survivors.concat(born);

    if (st.food.length >= 2 && rand() < 0.3) {
      const i = Math.floor((rand() * st.food.length) / 2) * 2;
      st.food.splice(i, 2);
    }
    if (st.food.length < FOOD_CAP * 2 && rand() < 0.5 * factor) st.food.push(rand() * width, rand() * height);

    if (st.tick < scenario.warmupTicks && st.creatures.length < scenario.minPopulation) {
      const count = scenario.minPopulation - st.creatures.length;
      for (let i = 0; i < count; i++) st.creatures.push(spawnRandom());
      out.push({ tick: st.tick, type: 'refill', count });
    }
    if (st.creatures.length === 0 && st.tick >= scenario.warmupTicks) {
      st.extinct = true;
      out.push({ tick: st.tick, type: 'extinction' });
    }
    return out;
  };

  const stage = (age) => (age < ADULT_AGE ? 'juvenile' : age > ELDER_AGE ? 'elder' : 'adult');

  const frame = () => ({
    tick: st.tick,
    temperature: temperature(),
    foodRegrowthFactor: foodFactor(),
    food: Float32Array.from(st.food),
    creatures: st.creatures.map((c) => ({
      id: c.id, x: c.x, y: c.y, heading: c.heading, size: c.genome.traits.size, energy: c.energy, age: c.age,
      stage: stage(c.age), species: 1, hue: c.genome.traits.colorHue, diet: c.genome.traits.diet,
    })),
  });

  const geneVector = (g) => {
    const v = TRAIT_NAMES.map((k) => (TRAIT_INIT[k][1] ? g.traits[k] / TRAIT_INIT[k][1] : 0));
    for (const w of g.brain) v.push(w);
    return v;
  };
  const diversity = () => {
    const n = st.creatures.length;
    const m = Math.min(n, 64);
    if (m < 2) return 0;
    const vs = [];
    for (let i = 0; i < m; i++) vs.push(geneVector(st.creatures[Math.floor((i * n) / m)].genome));
    let sum = 0;
    for (let i = 0; i < m; i++) {
      for (let j = i + 1; j < m; j++) {
        let d = 0;
        for (let k = 0; k < vs[i].length; k++) d += (vs[i][k] - vs[j][k]) ** 2;
        sum += Math.sqrt(d);
      }
    }
    return sum / ((m * (m - 1)) / 2);
  };

  const stats = () => {
    const n = st.creatures.length;
    const traits = {};
    for (const k of TRAIT_NAMES) {
      let sum = 0;
      let sq = 0;
      for (const c of st.creatures) {
        sum += c.genome.traits[k];
        sq += c.genome.traits[k] ** 2;
      }
      const mean = n ? sum / n : 0;
      traits[k] = { mean, sd: n ? Math.sqrt(Math.max(0, sq / n - mean * mean)) : 0 };
    }
    const sample = {
      tick: st.tick, population: n, births: st.births, deaths: st.deaths, temperature: temperature(),
      foodCount: st.food.length / 2, traits, diversity: diversity(), species: n ? { 1: n } : {},
    };
    st.births = 0;
    st.deaths = 0;
    return sample;
  };

  const inspect = (id) => {
    const c = st.creatures.find((x) => x.id === id);
    if (!c) return null;
    return {
      id: c.id, genome: { traits: { ...c.genome.traits }, brain: c.genome.brain.slice() }, generation: c.generation,
      parents: c.parents ? [c.parents[0], c.parents[1]] : null, children: c.children, species: 1,
      brainInputs: c.inputs.slice(), brainOutputs: c.outputs.slice(),
    };
  };

  // Float64 のバイト列ではなく JSON 文字列をハッシュする：バイト列だと -0 と 0 が別物になり、
  // JSON を経由した snapshot（-0 が 0 になる）から restore しただけで hash が変わってしまう。
  const hash = () => {
    const text = JSON.stringify(st);
    let a = 0x811c9dc5;
    let b = 0x9747b28c;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      a = Math.imul(a ^ ch, 0x01000193);
      b = Math.imul(b ^ ch, 0x85ebca6b) ^ (b >>> 13);
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  };

  init();
  return {
    get tick() { return st.tick; },
    get extinct() { return st.extinct; },
    step, frame, stats, inspect, hash,
    snapshot: () => JSON.parse(JSON.stringify(st)),
    restore: (s) => { st = JSON.parse(JSON.stringify(s)); },
  };
}
