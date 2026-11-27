export async function loadCreateSim(kind) {
  // 静的 import にしない：../sim/index.js が無い（または壊れている）と stub 指定でも読み込みに失敗するため。
  const mod = kind === 'stub' ? await import('./stub-sim.js') : await import('../sim/index.js');
  return mod.createSim;
}

export function begin(sim) {
  return sim.stats();
}

// 記録側と再生側で別々に step ループを書かない：stats() は births/deaths をリセットして状態を変えるので、
// 呼ぶ tick が両者で 1 つでも違うと、キーフレームから再計算した状態が記録時とずれる。
export function advance(sim, scenario) {
  const before = sim.tick;
  const events = sim.step();
  if (sim.tick === before) {
    if (!sim.extinct) throw new Error(`sim.step() が tick ${before} から進まない（extinct でもない）`);
    return { events, sample: null };
  }
  const sample = sim.tick % scenario.statsInterval === 0 ? sim.stats() : null;
  return { events, sample };
}

export function createRecorder(sim, scenario, { keyframes: wantKeyframes = true } = {}) {
  let started = false;
  let done = false;

  const run = (shouldYield = () => false) => {
    const delta = { computedUntil: 0, done: false, finalHash: null, keyframes: [], stats: [], events: [] };
    // snapshot をオブジェクトのまま持たない：文字列にしておけば sim の内部状態と共有される心配がなく、
    // メインスレッドへ送るときも save() のときも木構造をたどり直さずに済む。
    const keyframe = () => {
      if (wantKeyframes) delta.keyframes.push({ tick: sim.tick, json: JSON.stringify(sim.snapshot()) });
    };
    if (!started) {
      started = true;
      delta.stats.push(begin(sim));
      keyframe();
      if (sim.extinct || sim.tick >= scenario.ticks) done = true;
    }
    while (!done) {
      const { events, sample } = advance(sim, scenario);
      for (const e of events) delta.events.push(e);
      if (sample) delta.stats.push(sample);
      if (sim.tick % scenario.keyframeInterval === 0) keyframe();
      if (sim.extinct || sim.tick >= scenario.ticks) done = true;
      else if (shouldYield()) break;
    }
    delta.done = done;
    // 絶滅時に computedUntil を絶滅 tick で止めない：以後は何も起きないと確定しており、
    // 止めるとビューアは最後まで再生できず、計算待ちとの区別もつかなくなる。
    delta.computedUntil = done ? scenario.ticks : sim.tick;
    delta.finalHash = done ? sim.hash() : null;
    return delta;
  };

  return { run, get done() { return done; } };
}

export function createStore(scenario) {
  return { scenario, computedUntil: -1, done: false, finalHash: null, keyframes: [], stats: [], events: [] };
}

export function applyDelta(store, delta) {
  for (const k of delta.keyframes) store.keyframes.push(k);
  for (const s of delta.stats) store.stats.push(s);
  for (const e of delta.events) store.events.push(e);
  store.computedUntil = delta.computedUntil;
  store.done = delta.done;
  store.finalHash = delta.finalHash;
}

export function recordAll(sim, scenario, opts) {
  const store = createStore(scenario);
  applyDelta(store, createRecorder(sim, scenario, opts).run());
  return store;
}

export function isRunFile(input) {
  return input != null && input.version === 1 && Array.isArray(input.keyframes);
}

export function storeFromRunFile(runFile) {
  if (!isRunFile(runFile)) throw new Error('RunFile ではない（version 1 のみ対応）');
  return {
    scenario: runFile.scenario,
    computedUntil: runFile.computedUntil,
    done: true,
    finalHash: runFile.finalHash,
    keyframes: runFile.keyframes.map((k) => ({ tick: k.tick, json: JSON.stringify(k.snapshot) })),
    stats: runFile.stats,
    events: runFile.events,
  };
}

export function runFileParts(store) {
  const parts = [`{"version":1,"scenario":${JSON.stringify(store.scenario)},"computedUntil":${store.computedUntil},"keyframes":[`];
  store.keyframes.forEach((k, i) => parts.push(`${i ? ',' : ''}{"tick":${k.tick},"snapshot":${k.json}}`));
  parts.push(`],"stats":${JSON.stringify(store.stats)},"events":${JSON.stringify(store.events)},"finalHash":${JSON.stringify(store.finalHash)}}`);
  return parts;
}

export function createPlayer({ createSim, scenario, now = null, warn = (m) => console.warn(m) }) {
  const keyframes = [];
  const checked = new Set();
  let computedUntil = -1;
  let finalHash = null;
  let sim = null;
  let scratch = null;
  let stepMs = 0;
  let stepN = 0;
  let restoreMs = null;

  const floorIndex = (t) => {
    let lo = 0;
    let hi = keyframes.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (keyframes[mid].tick <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  };

  const compare = (key, label, want) => {
    if (checked.has(key)) return;
    checked.add(key);
    const got = sim.hash();
    if (got !== want) warn(`[replay] ${label} の hash が記録と食い違う（記録 ${want} / 再計算 ${got}）。別の JS エンジンか別の sim で作られた記録の可能性`);
  };

  // キーフレームに記録時の hash を持たせて比べない：RunFile の型に hash の欄が無い。
  // 代わりに snapshot を別の sim に restore して、その hash を記録側の値とする。
  const verify = () => {
    if (sim.tick % scenario.keyframeInterval === 0) {
      const kf = keyframes[floorIndex(sim.tick)];
      if (kf && kf.tick === sim.tick && !checked.has(kf.tick)) {
        scratch ??= createSim(scenario);
        scratch.restore(JSON.parse(kf.json));
        compare(kf.tick, `tick ${kf.tick} のキーフレーム`, scratch.hash());
      }
    }
    if (finalHash !== null && (sim.extinct || sim.tick === scenario.ticks)) compare('final', '最終状態', finalHash);
  };

  const restoreFrom = (kf) => {
    const t0 = now ? now() : 0;
    sim ??= createSim(scenario);
    sim.restore(JSON.parse(kf.json));
    if (now) {
      const d = now() - t0;
      restoreMs = restoreMs === null ? d : restoreMs * 0.7 + d * 0.3;
    }
  };

  // step 1 回ごとの時間ではなく合計で持つ：Worker の performance.now は 0.1ms 単位に丸められることがあり、
  // 連番再生の 1 step だけを測ると 0 ばかりになる。
  const forward = (t) => {
    const t0 = now ? now() : 0;
    let n = 0;
    while (sim.tick < t && !sim.extinct) {
      advance(sim, scenario);
      n++;
      verify();
    }
    if (now && n) {
      stepMs += now() - t0;
      stepN += n;
      if (stepN > 4096) { stepMs /= 2; stepN /= 2; }
    }
  };

  // 固定の tick 数をしきい値にしない：restore と step の費用の比は sim の実装と個体数で変わるので、
  // 実測した「飛ばせる step の時間 > restore の時間」で決める。未計測のうちは restore して計測値を得る。
  const worthJumping = (skipped) => restoreMs === null || stepN === 0 || skipped * (stepMs / stepN) > restoreMs;

  const seek = (t) => {
    if (!Number.isInteger(t) || t < 0 || t > computedUntil) {
      throw new RangeError(`tick ${t} は計算済みの範囲 0..${computedUntil} の外`);
    }
    const kf = keyframes[floorIndex(t)];
    if (!kf) throw new RangeError(`tick ${t} 以前のキーフレームが無い`);
    let mode;
    if (sim && (sim.tick === t || (sim.extinct && t > sim.tick))) mode = 'hold';
    // 連番（t = 現在 + 1）には費用の比較を適用しない：restore が step より安い sim だと、キーフレームの
    // 境界を踏むたびに restore になり、再計算した状態とキーフレームを照合する機会が無くなる。
    else if (!sim || t < sim.tick || (t > sim.tick + 1 && kf.tick > sim.tick && worthJumping(kf.tick - sim.tick))) {
      restoreFrom(kf);
      mode = 'restore';
    } else mode = 'forward';
    const from = sim.tick;
    forward(t);
    return { tick: sim.tick, mode, from, steps: sim.tick - from };
  };

  return {
    extend(delta) {
      for (const k of delta.keyframes) keyframes.push(k);
      computedUntil = delta.computedUntil;
      finalHash = delta.finalHash;
    },
    seek,
    frame: () => sim.frame(),
    inspect: (id) => sim.inspect(id),
    hash: () => sim.hash(),
    costs: () => {
      const perStep = stepN ? stepMs / stepN : null;
      return { stepMs: perStep, restoreMs, breakEvenTicks: perStep && restoreMs !== null ? restoreMs / perStep : null };
    },
  };
}
