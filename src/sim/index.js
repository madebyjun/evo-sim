import { TRAIT_NAMES, BRAIN_INPUTS, BRAIN_HIDDEN, BRAIN_OUTPUTS, BRAIN_WEIGHT_COUNT } from '../contract/constants.js';
import * as dm from './dmath.js';
import { createRng } from './rng.js';
import { toBase64, fromBase64, createHasher } from './codec.js';
import { resolveParams, traitTable } from './params.js';
import { diversity, recluster } from './species.js';

const NT = TRAIT_NAMES.length;
const NI = BRAIN_INPUTS.length;
const NH = BRAIN_HIDDEN;
const NO = BRAIN_OUTPUTS.length;
const GENES = NT + BRAIN_WEIGHT_COUNT;
const OUT_BASE = NT + (NI + 1) * NH;
const IO = NI + NO;

const SIZE = 0;
const MAX_SPEED = 1;
const SENSE = 2;
const T_OPT = 3;
const T_TOL = 4;
const REPRO = 5;
const CHOOSY = 6;
const HUE = 7;
const DIET = 8;

const C64 = 12;
const C32 = GENES + IO;
const CELL = 60;
const PI = Math.PI;
const TAU = 2 * PI;
const SNAPSHOT_VERSION = 1;

function hueDiff(a, b) {
  let d = Math.abs(a - b);
  if (d > 180) d = 360 - d;
  return d / 180;
}

export function createSim(scenario) {
  const P = resolveParams(scenario.params);
  const W = scenario.world.width;
  const H = scenario.world.height;
  const HW = W / 2;
  const HH = H / 2;
  const traits = traitTable(scenario);
  const invSd = traits.map((t) => (t.sd > 0 ? 1 / t.sd : 0));
  const scheduled = scenario.events.map((spec, order) => ({ spec, order }));
  scheduled.sort((a, b) => a.spec.tick - b.spec.tick || a.order - b.order);
  const random = scenario.randomEvents && scenario.randomEvents.ratePerTick > 0 && scenario.randomEvents.types.length > 0
    ? scenario.randomEvents
    : null;

  const cols = Math.max(1, Math.floor(W / CELL));
  const rows = Math.max(1, Math.floor(H / CELL));
  const cw = W / cols;
  const ch = H / rows;
  const minCell = Math.min(cw, ch);
  const nCells = cols * rows;

  // 餌場の配置にシミュレーション本体の PRNG を使わない：
  // 餌場は snapshot に入れず scenario から再構成するので、本体の乱数列と独立でなければならない。
  const nPatches = Math.max(1, Math.round(P.foodPatches));
  const patchX = new Float64Array(nPatches);
  const patchY = new Float64Array(nPatches);
  {
    const layout = createRng((scenario.seed ^ 0x5eedf00d) >>> 0);
    for (let k = 0; k < nPatches; k++) {
      patchX[k] = layout.next() * W;
      patchY[k] = layout.next() * H;
    }
  }
  const patchCap = (P.foodMax * (1 - P.foodUniformFraction)) / nPatches;
  const uniformCap = P.foodMax * P.foodUniformFraction;

  const rng = createRng(scenario.seed >>> 0);
  let tick = 0;
  let extinct = false;
  let nextId = 1;
  let nextEvent = 0;
  let active = [];
  let foodAcc = 0;
  let births = 0;
  let deaths = 0;
  const speciesState = { nextSpecies: 2, live: [1] };

  let creatures = [];
  let nFood = 0;
  let fxy = new Float32Array(2 * Math.ceil(P.foodMax + 16));
  let fpatch = new Uint8Array(Math.ceil(P.foodMax + 16));
  const patchCount = new Int32Array(nPatches + 1);

  let scratchCap = 0;
  let nearFood;
  let nearMate;
  let nearMateD2;
  let turnOut;
  let throttleOut;
  let cItems;
  let deadFlag;
  let eaten = new Uint8Array(fpatch.length);
  let claimSize = new Float64Array(fpatch.length);
  let claimBy = new Int32Array(fpatch.length);
  let fItems = new Int32Array(fpatch.length);
  const fStart = new Int32Array(nCells + 1);
  const cStart = new Int32Array(nCells + 1);
  const fill = new Int32Array(nCells);
  const hidden = new Float64Array(NH);

  function ensureScratch(n) {
    if (n <= scratchCap) return;
    scratchCap = Math.max(256, n * 2);
    nearFood = new Int32Array(scratchCap);
    nearMate = new Int32Array(scratchCap);
    nearMateD2 = new Float64Array(scratchCap);
    turnOut = new Float64Array(scratchCap);
    throttleOut = new Float64Array(scratchCap);
    cItems = new Int32Array(scratchCap);
    deadFlag = new Uint8Array(scratchCap);
  }

  function wrapX(x) {
    x %= W;
    return x < 0 ? x + W : x;
  }
  function wrapY(y) {
    y %= H;
    return y < 0 ? y + H : y;
  }
  function cellOf(x, y) {
    let cx = Math.floor(x / cw);
    let cy = Math.floor(y / ch);
    if (cx >= cols) cx = cols - 1;
    if (cy >= rows) cy = rows - 1;
    return cy * cols + cx;
  }

  function temperatureAt() {
    const s = scenario.temperature;
    let t = s.base;
    if (s.seasonPeriod > 0) t += s.seasonAmplitude * dm.sin((TAU * tick) / s.seasonPeriod);
    for (let i = 0; i < active.length; i++) if (active[i].spec.type === 'temperature') t += active[i].spec.delta;
    return t;
  }
  function regrowthFactor() {
    let f = 1;
    for (let i = 0; i < active.length; i++) if (active[i].spec.type === 'famine') f *= active[i].spec.factor;
    return f;
  }

  function bodySize(c) {
    const s = c.g[SIZE];
    return c.age < P.juvenileAge ? s * (0.5 + (0.5 * c.age) / P.juvenileAge) : s;
  }
  function stageOf(c) {
    return c.age < P.juvenileAge ? 'juvenile' : c.age < P.elderAge ? 'adult' : 'elder';
  }

  function addFood(x, y, patch) {
    if (nFood >= fpatch.length) {
      const cap = fpatch.length * 2;
      const nxy = new Float32Array(cap * 2);
      nxy.set(fxy);
      fxy = nxy;
      const np = new Uint8Array(cap);
      np.set(fpatch);
      fpatch = np;
      eaten = new Uint8Array(cap);
      claimSize = new Float64Array(cap);
      claimBy = new Int32Array(cap);
      fItems = new Int32Array(cap);
    }
    fxy[2 * nFood] = x;
    fxy[2 * nFood + 1] = y;
    fpatch[nFood] = patch;
    patchCount[patch]++;
    nFood++;
  }

  // 上限に達した餌場でも乱数は同じ数だけ引く：
  // 引く回数を餌の残量に依存させても決定論は保てるが、餌場ごとの乱数消費が読めなくなり調整しづらい。
  function spawnFood() {
    const u = rng.next();
    if (u < P.foodUniformFraction) {
      const x = rng.next() * W;
      const y = rng.next() * H;
      if (patchCount[nPatches] < uniformCap) addFood(x, y, nPatches);
      return;
    }
    const k = Math.min(nPatches - 1, Math.floor(rng.next() * nPatches));
    const r = P.foodPatchRadius * Math.sqrt(-2 * dm.log(1 - rng.next()));
    const a = TAU * rng.next();
    if (patchCount[k] < patchCap) addFood(wrapX(patchX[k] + r * dm.cos(a)), wrapY(patchY[k] + r * dm.sin(a)), k);
  }

  function compactFood() {
    let w = 0;
    for (let i = 0; i < nFood; i++) {
      if (eaten[i]) {
        eaten[i] = 0;
        patchCount[fpatch[i]]--;
        continue;
      }
      if (w !== i) {
        fxy[2 * w] = fxy[2 * i];
        fxy[2 * w + 1] = fxy[2 * i + 1];
        fpatch[w] = fpatch[i];
      }
      w++;
    }
    nFood = w;
  }

  function newCreature() {
    return {
      id: nextId++,
      x: 0,
      y: 0,
      h: 0,
      e: 0,
      age: 0,
      cd: 0,
      gen: 0,
      pa: -1,
      pb: -1,
      kids: 0,
      sp: 1,
      g: new Float32Array(GENES),
      io: new Float32Array(IO),
    };
  }

  function clampTrait(i, v) {
    const t = traits[i];
    if (i === HUE) {
      v %= 360;
      return v < 0 ? v + 360 : v;
    }
    return v < t.min ? t.min : v > t.max ? t.max : v;
  }

  function randomCreature() {
    const c = newCreature();
    for (let i = 0; i < NT; i++) {
      if (i === DIET) c.g[i] = 0;
      else if (i === HUE) c.g[i] = rng.next() * 360;
      else c.g[i] = clampTrait(i, traits[i].mean + traits[i].sd * rng.gauss());
    }
    for (let i = NT; i < GENES; i++) c.g[i] = P.brainInitSd * rng.gauss();
    // 一様な位置に置かない：餌場の外に落ちた個体は脳の良し悪しに関係なく餓死し、
    // 補充が「餌場に落ちたかどうか」のくじ引きになってしまうため。
    const k = Math.min(nPatches - 1, Math.floor(rng.next() * nPatches));
    const r = P.foodPatchRadius * Math.sqrt(-2 * dm.log(1 - rng.next()));
    const a = TAU * rng.next();
    c.x = wrapX(patchX[k] + r * dm.cos(a));
    c.y = wrapY(patchY[k] + r * dm.sin(a));
    c.h = (rng.next() * 2 - 1) * PI;
    c.age = Math.floor(rng.next() * P.elderAge * 0.5);
    c.e = 0.5 * P.energyCapacity * c.g[SIZE];
    return c;
  }

  function breed(a, b) {
    const c = newCreature();
    const g = c.g;
    for (let i = 0; i < NT; i++) {
      if (i === DIET) {
        g[i] = 0;
        continue;
      }
      const v = (rng.next() < 0.5 ? a : b).g[i];
      const sd = i === HUE ? P.hueMutationSd : traits[i].sd * P.mutationScale;
      g[i] = clampTrait(i, v + sd * rng.gauss());
    }
    // 重みを 1 個ずつ独立に交叉させない：同じ隠れユニットに入る重みは組で機能するので、
    // ばらすと両親どちらの回路も壊れた子ばかりになる。
    for (let j = 0; j < NH; j++) {
      const src = (rng.next() < 0.5 ? a : b).g;
      const base = NT + j * (NI + 1);
      for (let i = 0; i <= NI; i++) g[base + i] = src[base + i];
    }
    for (let k = 0; k < NO; k++) {
      const src = (rng.next() < 0.5 ? a : b).g;
      const base = OUT_BASE + k * (NH + 1);
      for (let i = 0; i <= NH; i++) g[base + i] = src[base + i];
    }
    for (let i = NT; i < GENES; i++) {
      if (rng.next() < P.brainMutationRate) g[i] += P.brainMutationSd * rng.gauss();
    }

    let dx = b.x - a.x;
    let dy = b.y - a.y;
    if (dx > HW) dx -= W;
    else if (dx < -HW) dx += W;
    if (dy > HH) dy -= H;
    else if (dy < -HH) dy += H;
    c.x = wrapX(a.x + dx / 2);
    c.y = wrapY(a.y + dy / 2);
    c.h = (rng.next() * 2 - 1) * PI;

    const giveA = P.reproInvest * a.g[REPRO] * P.energyCapacity * a.g[SIZE];
    const giveB = P.reproInvest * b.g[REPRO] * P.energyCapacity * b.g[SIZE];
    a.e -= giveA;
    b.e -= giveB;
    c.e = Math.min(giveA + giveB, P.energyCapacity * g[SIZE]);
    c.gen = Math.max(a.gen, b.gen) + 1;
    c.pa = a.id;
    c.pb = b.id;
    c.sp = a.sp;
    a.kids++;
    b.kids++;
    a.cd = P.mateCooldown;
    b.cd = P.mateCooldown;
    return c;
  }

  function canMate(c) {
    return c.cd <= 0 && c.age >= P.juvenileAge && c.age < P.elderAge && c.e >= c.g[REPRO] * P.energyCapacity * c.g[SIZE];
  }

  function buildGrids() {
    const n = creatures.length;
    fStart.fill(0);
    for (let i = 0; i < nFood; i++) fStart[cellOf(fxy[2 * i], fxy[2 * i + 1]) + 1]++;
    for (let c = 0; c < nCells; c++) {
      fStart[c + 1] += fStart[c];
      fill[c] = fStart[c];
    }
    for (let i = 0; i < nFood; i++) fItems[fill[cellOf(fxy[2 * i], fxy[2 * i + 1])]++] = i;

    cStart.fill(0);
    for (let i = 0; i < n; i++) cStart[cellOf(creatures[i].x, creatures[i].y) + 1]++;
    for (let c = 0; c < nCells; c++) {
      cStart[c + 1] += cStart[c];
      fill[c] = cStart[c];
    }
    for (let i = 0; i < n; i++) cItems[fill[cellOf(creatures[i].x, creatures[i].y)]++] = i;
  }

  function sense(i, temp) {
    const c = creatures[i];
    const g = c.g;
    const io = c.io;
    const x = c.x;
    const y = c.y;
    const range = g[SENSE];
    const range2 = range * range;
    const R = Math.ceil(range / minCell);
    let cx = Math.floor(x / cw);
    let cy = Math.floor(y / ch);
    if (cx >= cols) cx = cols - 1;
    if (cy >= rows) cy = rows - 1;

    let fBest = range2;
    let fIdx = -1;
    let fdx = 0;
    let fdy = 0;
    for (let r = 0; r <= R; r++) {
      for (let oy = -r; oy <= r; oy++) {
        const row = (((cy + oy) % rows) + rows) % rows;
        const stepX = oy === -r || oy === r || r === 0 ? 1 : 2 * r;
        for (let ox = -r; ox <= r; ox += stepX) {
          const cell = row * cols + ((((cx + ox) % cols) + cols) % cols);
          for (let k = fStart[cell], end = fStart[cell + 1]; k < end; k++) {
            const j = fItems[k];
            let dx = fxy[2 * j] - x;
            let dy = fxy[2 * j + 1] - y;
            if (dx > HW) dx -= W;
            else if (dx < -HW) dx += W;
            if (dy > HH) dy -= H;
            else if (dy < -HH) dy += H;
            const d2 = dx * dx + dy * dy;
            if (d2 < fBest || (d2 === fBest && fIdx >= 0 && j < fIdx)) {
              fBest = d2;
              fIdx = j;
              fdx = dx;
              fdy = dy;
            }
          }
        }
      }
      const reach = r * minCell;
      if (fIdx >= 0 && fBest <= reach * reach) break;
    }

    let oBest = range2;
    let oIdx = -1;
    let odx = 0;
    let ody = 0;
    let mBest = range2;
    let mIdx = -1;
    let mdx = 0;
    let mdy = 0;
    for (let r = 0; r <= R; r++) {
      for (let oy = -r; oy <= r; oy++) {
        const row = (((cy + oy) % rows) + rows) % rows;
        const stepX = oy === -r || oy === r || r === 0 ? 1 : 2 * r;
        for (let ox = -r; ox <= r; ox += stepX) {
          const cell = row * cols + ((((cx + ox) % cols) + cols) % cols);
          for (let k = cStart[cell], end = cStart[cell + 1]; k < end; k++) {
            const j = cItems[k];
            if (j === i) continue;
            const o = creatures[j];
            let dx = o.x - x;
            let dy = o.y - y;
            if (dx > HW) dx -= W;
            else if (dx < -HW) dx += W;
            if (dy > HH) dy -= H;
            else if (dy < -HH) dy += H;
            const d2 = dx * dx + dy * dy;
            if (d2 < oBest || (d2 === oBest && oIdx >= 0 && j < oIdx)) {
              oBest = d2;
              oIdx = j;
              odx = dx;
              ody = dy;
            }
            if (o.age >= P.juvenileAge && o.age < P.elderAge && (d2 < mBest || (d2 === mBest && mIdx >= 0 && j < mIdx))) {
              mBest = d2;
              mIdx = j;
              mdx = dx;
              mdy = dy;
            }
          }
        }
      }
      const reach2 = r * minCell * (r * minCell);
      if (oIdx >= 0 && mIdx >= 0 && oBest <= reach2 && mBest <= reach2) break;
    }

    nearFood[i] = fIdx;
    nearMate[i] = mIdx;
    nearMateD2[i] = mBest;

    const h = c.h;
    if (fIdx >= 0) {
      let a = dm.atan2(fdy, fdx) - h;
      if (a > PI) a -= TAU;
      else if (a < -PI) a += TAU;
      io[0] = a / PI;
      io[1] = Math.sqrt(fBest) / range;
    } else {
      io[0] = 0;
      io[1] = 1;
    }
    if (mIdx >= 0) {
      let a = dm.atan2(mdy, mdx) - h;
      if (a > PI) a -= TAU;
      else if (a < -PI) a += TAU;
      io[2] = a / PI;
      io[3] = Math.sqrt(mBest) / range;
    } else {
      io[2] = 0;
      io[3] = 1;
    }
    if (oIdx >= 0) {
      const o = creatures[oIdx];
      let a = dm.atan2(ody, odx) - h;
      if (a > PI) a -= TAU;
      else if (a < -PI) a += TAU;
      io[4] = a / PI;
      io[5] = Math.sqrt(oBest) / range;
      const so = bodySize(o);
      const ss = bodySize(c);
      // 単純な比 other/self を入力にしない：上限がなく、tanh の隠れ層がすぐ飽和するため。
      io[6] = (so - ss) / (so + ss);
      io[7] = hueDiff(o.g[HUE], g[HUE]);
    } else {
      io[4] = 0;
      io[5] = 1;
      io[6] = 0;
      io[7] = 0;
    }
    io[8] = c.e / (P.energyCapacity * g[SIZE]);
    io[9] = Math.min(1, Math.abs(temp - g[T_OPT]) / g[T_TOL]);

    let w = NT;
    for (let j = 0; j < NH; j++) {
      let s = 0;
      for (let k = 0; k < NI; k++) s += g[w + k] * io[k];
      hidden[j] = dm.tanh(s + g[w + NI]);
      w += NI + 1;
    }
    let s0 = g[w + NH];
    let s1 = g[w + NH + 1 + NH];
    for (let j = 0; j < NH; j++) {
      s0 += g[w + j] * hidden[j];
      s1 += g[w + NH + 1 + j] * hidden[j];
    }
    const turn = dm.tanh(s0);
    const throttle = 1 / (1 + dm.exp(-s1));
    io[NI] = turn;
    io[NI + 1] = throttle;
    turnOut[i] = turn;
    throttleOut[i] = throttle;
  }

  function startEvent(spec, events) {
    let killed = 0;
    if (spec.type === 'cataclysm') {
      if (spec.x === undefined || spec.y === undefined) spec = { ...spec, ...densestPatch() };
      const r2 = spec.radius * spec.radius;
      const inside = (x, y) => {
        let dx = Math.abs(x - spec.x) % W;
        let dy = Math.abs(y - spec.y) % H;
        if (dx > HW) dx = W - dx;
        if (dy > HH) dy = H - dy;
        return dx * dx + dy * dy <= r2;
      };
      const before = creatures.length;
      creatures = creatures.filter((c) => !inside(c.x, c.y));
      killed = before - creatures.length;
      deaths += killed;
      for (let i = 0; i < nFood; i++) if (inside(fxy[2 * i], fxy[2 * i + 1])) eaten[i] = 1;
      compactFood();
    } else if (spec.duration !== undefined && spec.duration !== null) {
      active.push({ spec, end: tick + spec.duration });
    } else {
      active.push({ spec, end: null });
    }
    events.push({ tick, type: 'catastrophe', spec, killed });
  }

  function densestPatch() {
    const reach2 = 4 * P.foodPatchRadius * P.foodPatchRadius;
    let best = 0;
    let bestCount = -1;
    for (let k = 0; k < patchX.length; k++) {
      let count = 0;
      for (const c of creatures) {
        let dx = Math.abs(c.x - patchX[k]) % W;
        let dy = Math.abs(c.y - patchY[k]) % H;
        if (dx > HW) dx = W - dx;
        if (dy > HH) dy = H - dy;
        if (dx * dx + dy * dy <= reach2) count++;
      }
      if (count > bestCount) {
        best = k;
        bestCount = count;
      }
    }
    return { x: patchX[best], y: patchY[best] };
  }

  function randomSpec() {
    const types = random.types;
    const type = types[Math.min(types.length - 1, Math.floor(rng.next() * types.length))];
    const duration = Math.round(P.randomDurationMin + rng.next() * (P.randomDurationMax - P.randomDurationMin));
    if (type === 'temperature') {
      const sign = rng.next() < 0.5 ? -1 : 1;
      return { tick, type, delta: sign * P.randomTempDeltaMax * (0.5 + 0.5 * rng.next()), duration };
    }
    if (type === 'famine') {
      return { tick, type, factor: P.randomFamineFactorMin + rng.next() * (P.randomFamineFactorMax - P.randomFamineFactorMin), duration };
    }
    return {
      tick,
      type,
      x: rng.next() * W,
      y: rng.next() * H,
      radius: P.randomRadiusMin + rng.next() * (P.randomRadiusMax - P.randomRadiusMin),
    };
  }

  function step() {
    if (extinct) return [];
    tick++;
    const events = [];

    if (active.length > 0) {
      const still = [];
      for (const a of active) {
        if (a.end !== null && tick >= a.end) events.push({ tick, type: 'catastropheEnd', spec: a.spec });
        else still.push(a);
      }
      active = still;
    }
    while (nextEvent < scheduled.length && scheduled[nextEvent].spec.tick <= tick) {
      startEvent(scheduled[nextEvent++].spec, events);
    }
    if (random && rng.next() < random.ratePerTick) startEvent(randomSpec(), events);

    const temp = temperatureAt();

    foodAcc += P.foodRate * regrowthFactor();
    while (foodAcc >= 1) {
      foodAcc -= 1;
      spawnFood();
    }

    const n = creatures.length;
    ensureScratch(n);
    buildGrids();
    for (let i = 0; i < n; i++) sense(i, temp);

    // 同じ餌を狙った個体を添字順（＝年長順）で勝たせない：
    // 体の大きさに利点がなくなり、size が下限に張り付くため。大きい方が取る。
    for (let i = 0; i < n; i++) {
      const f = nearFood[i];
      if (f < 0) continue;
      const c = creatures[i];
      let dx = fxy[2 * f] - c.x;
      let dy = fxy[2 * f + 1] - c.y;
      if (dx > HW) dx -= W;
      else if (dx < -HW) dx += W;
      if (dy > HH) dy -= H;
      else if (dy < -HH) dy += H;
      const body = bodySize(c);
      const reach = P.eatRadius + P.eatRadiusPerSize * body;
      if (dx * dx + dy * dy > reach * reach) continue;
      if (!eaten[f] || body > claimSize[f]) {
        eaten[f] = 1;
        claimSize[f] = body;
        claimBy[f] = i;
      }
    }
    for (let i = 0; i < n; i++) {
      const f = nearFood[i];
      if (f < 0 || !eaten[f] || claimBy[f] !== i) continue;
      const c = creatures[i];
      const cap = P.energyCapacity * c.g[SIZE];
      c.e = Math.min(cap, c.e + P.foodEnergy * (c.age >= P.elderAge ? P.elderDigest : 1));
    }

    const newborns = [];
    const mate2 = P.mateDistance * P.mateDistance;
    for (let i = 0; i < n; i++) {
      const m = nearMate[i];
      if (m < 0 || nearMateD2[i] > mate2) continue;
      const a = creatures[i];
      const b = creatures[m];
      if (!canMate(a) || !canMate(b)) continue;
      const d = hueDiff(a.g[HUE], b.g[HUE]);
      if (d > 1 - a.g[CHOOSY] || d > 1 - b.g[CHOOSY]) continue;
      newborns.push(breed(a, b));
    }

    let dead = 0;
    for (let i = 0; i < n; i++) {
      const c = creatures[i];
      const g = c.g;
      const elder = c.age >= P.elderAge;
      const body = bodySize(c);
      const v = throttleOut[i] * g[MAX_SPEED] * (elder ? P.elderSpeed : 1);
      let h = c.h + turnOut[i] * P.maxTurn;
      if (h > PI) h -= TAU;
      else if (h < -PI) h += TAU;
      c.h = h;
      c.x = wrapX(c.x + dm.cos(h) * v);
      c.y = wrapY(c.y + dm.sin(h) * v);

      const off = Math.abs(temp - g[T_OPT]) / g[T_TOL];
      const stress = off < 1 ? off : 1;
      let cost =
        P.basalCost * body +
        P.moveCost * body * v * v +
        P.senseCost * g[SENSE] +
        P.toleranceCost * g[T_TOL] +
        P.speedCost * g[MAX_SPEED];
      cost *= 1 + P.stressCost * stress * stress;
      if (c.age < P.juvenileAge) cost += (P.growthCost * P.energyCapacity * g[SIZE]) / P.juvenileAge;
      if (off > 1) cost += P.overToleranceDrain * (off - 1) * P.energyCapacity * g[SIZE];
      c.e -= cost;
      c.age++;
      if (c.cd > 0) c.cd--;
      if (c.e <= 0 || c.age >= P.maxAge) {
        deadFlag[i] = 1;
        dead++;
      }
    }

    if (dead > 0) {
      creatures = creatures.filter((c, i) => !deadFlag[i]);
      deadFlag.fill(0, 0, n);
      deaths += dead;
    }
    for (const c of newborns) creatures.push(c);
    births += newborns.length;
    compactFood();

    if (tick < scenario.warmupTicks && creatures.length < scenario.minPopulation) {
      const count = scenario.minPopulation - creatures.length;
      for (let i = 0; i < count; i++) creatures.push(randomCreature());
      events.push({ tick, type: 'refill', count });
    }

    if (tick % P.speciesInterval === 0) {
      // 補充中は種 1（未分化の初期集団）を絶滅扱いにしない：
      // 補充個体は種 1 として入るので、絶滅を出すと同じ id が後から復活してしまう。
      const keep = tick < scenario.warmupTicks ? 1 : -1;
      for (const e of recluster(creatures, invSd, P.speciesThreshold, P.speciesMinSize, speciesState, keep)) {
        events.push({ tick, ...e });
      }
    }

    if (creatures.length === 0 && tick >= scenario.warmupTicks) {
      extinct = true;
      events.push({ tick, type: 'extinction' });
    }
    return events;
  }

  function encode() {
    const n = creatures.length;
    const f64 = new Float64Array(n * C64);
    const f32 = new Float32Array(n * C32);
    for (let i = 0; i < n; i++) {
      const c = creatures[i];
      const o = i * C64;
      f64[o] = c.id;
      f64[o + 1] = c.x;
      f64[o + 2] = c.y;
      f64[o + 3] = c.h;
      f64[o + 4] = c.e;
      f64[o + 5] = c.age;
      f64[o + 6] = c.cd;
      f64[o + 7] = c.gen;
      f64[o + 8] = c.pa;
      f64[o + 9] = c.pb;
      f64[o + 10] = c.kids;
      f64[o + 11] = c.sp;
      f32.set(c.g, i * C32);
      f32.set(c.io, i * C32 + GENES);
    }
    return {
      meta: {
        tick,
        extinct,
        nextId,
        nextSpecies: speciesState.nextSpecies,
        liveSpecies: speciesState.live.slice(),
        rng: rng.getState(),
        nextEvent,
        active: active.map((a) => ({ spec: { ...a.spec }, end: a.end })),
        foodAcc,
      },
      c64: new Uint8Array(f64.buffer),
      c32: new Uint8Array(f32.buffer),
      food: new Uint8Array(fxy.buffer, 0, nFood * 8),
      fpatch: fpatch.subarray(0, nFood),
    };
  }

  function snapshot() {
    const s = encode();
    return {
      v: SNAPSHOT_VERSION,
      meta: s.meta,
      births,
      deaths,
      c64: toBase64(s.c64),
      c32: toBase64(s.c32),
      food: toBase64(s.food),
      fpatch: toBase64(s.fpatch),
    };
  }

  function restore(s) {
    if (!s || s.v !== SNAPSHOT_VERSION) throw new Error('unsupported snapshot');
    const m = s.meta;
    tick = m.tick;
    extinct = m.extinct;
    nextId = m.nextId;
    speciesState.nextSpecies = m.nextSpecies;
    speciesState.live = m.liveSpecies.slice();
    rng.setState(m.rng);
    nextEvent = m.nextEvent;
    active = m.active.map((a) => ({ spec: { ...a.spec }, end: a.end }));
    foodAcc = m.foodAcc;
    births = s.births;
    deaths = s.deaths;

    const b64 = fromBase64(s.c64);
    const b32 = fromBase64(s.c32);
    const f64 = new Float64Array(b64.buffer, 0, b64.length / 8);
    const f32 = new Float32Array(b32.buffer, 0, b32.length / 4);
    const n = f64.length / C64;
    creatures = new Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * C64;
      const g = f32.slice(i * C32, i * C32 + GENES);
      const io = f32.slice(i * C32 + GENES, (i + 1) * C32);
      creatures[i] = {
        id: f64[o],
        x: f64[o + 1],
        y: f64[o + 2],
        h: f64[o + 3],
        e: f64[o + 4],
        age: f64[o + 5],
        cd: f64[o + 6],
        gen: f64[o + 7],
        pa: f64[o + 8],
        pb: f64[o + 9],
        kids: f64[o + 10],
        sp: f64[o + 11],
        g,
        io,
      };
    }

    const fb = fromBase64(s.food);
    const fp = fromBase64(s.fpatch);
    const food = new Float32Array(fb.buffer, 0, fb.length / 4);
    nFood = 0;
    patchCount.fill(0);
    eaten.fill(0);
    for (let i = 0; i < fp.length; i++) addFood(food[2 * i], food[2 * i + 1], fp[i]);
  }

  // births / deaths（前回 stats() からの累計）は hash に入れない：
  // stats() を呼ぶ記録用 sim と呼ばない再生用 sim で hash が食い違ってしまうため。
  function hash() {
    const s = encode();
    const h = createHasher();
    h.string(JSON.stringify(s.meta));
    h.bytes(s.c64);
    h.bytes(s.c32);
    h.bytes(s.food);
    h.bytes(s.fpatch);
    return h.digest();
  }

  function frame() {
    return {
      tick,
      temperature: temperatureAt(),
      foodRegrowthFactor: regrowthFactor(),
      food: fxy.slice(0, 2 * nFood),
      creatures: creatures.map((c) => ({
        id: c.id,
        x: c.x,
        y: c.y,
        heading: c.h,
        size: bodySize(c),
        energy: Math.max(0, Math.min(1, c.e / (P.energyCapacity * c.g[SIZE]))),
        age: c.age,
        stage: stageOf(c),
        species: c.sp,
        hue: c.g[HUE],
        diet: c.g[DIET],
      })),
    };
  }

  function stats() {
    const n = creatures.length;
    const traitStats = {};
    for (let t = 0; t < NT; t++) {
      let mean = 0;
      let sd = 0;
      if (n > 0 && t === HUE) {
        // 色相を算術平均しない：0° 付近の集団の平均が 180° になってしまうため。
        let sx = 0;
        let sy = 0;
        for (let i = 0; i < n; i++) {
          const a = (creatures[i].g[t] * PI) / 180;
          sx += dm.cos(a);
          sy += dm.sin(a);
        }
        mean = (dm.atan2(sy, sx) * 180) / PI;
        if (mean < 0) mean += 360;
        let ss = 0;
        for (let i = 0; i < n; i++) {
          const d = hueDiff(creatures[i].g[t], mean) * 180;
          ss += d * d;
        }
        sd = Math.sqrt(ss / n);
      } else if (n > 0) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += creatures[i].g[t];
        mean = sum / n;
        let ss = 0;
        for (let i = 0; i < n; i++) {
          const d = creatures[i].g[t] - mean;
          ss += d * d;
        }
        sd = Math.sqrt(ss / n);
      }
      traitStats[TRAIT_NAMES[t]] = { mean, sd };
    }
    const species = {};
    for (let i = 0; i < n; i++) species[creatures[i].sp] = (species[creatures[i].sp] || 0) + 1;
    const sample = {
      tick,
      population: n,
      births,
      deaths,
      temperature: temperatureAt(),
      foodCount: nFood,
      traits: traitStats,
      diversity: diversity(creatures, invSd),
      species,
    };
    births = 0;
    deaths = 0;
    return sample;
  }

  function inspect(id) {
    let lo = 0;
    let hi = creatures.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = creatures[mid];
      if (c.id === id) {
        const t = {};
        for (let i = 0; i < NT; i++) t[TRAIT_NAMES[i]] = c.g[i];
        return {
          id: c.id,
          genome: { traits: t, brain: Array.from(c.g.subarray(NT)) },
          generation: c.gen,
          parents: c.pa < 0 ? null : [c.pa, c.pb],
          children: c.kids,
          species: c.sp,
          brainInputs: Array.from(c.io.subarray(0, NI)),
          brainOutputs: Array.from(c.io.subarray(NI)),
        };
      }
      if (c.id < id) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  for (let i = 0; i < Math.floor(P.foodMax * P.initialFoodFraction); i++) spawnFood();
  for (let i = 0; i < scenario.initialPopulation; i++) creatures.push(randomCreature());

  return {
    get tick() {
      return tick;
    },
    get extinct() {
      return extinct;
    },
    step,
    snapshot,
    restore,
    frame,
    stats,
    inspect,
    hash,
  };
}
