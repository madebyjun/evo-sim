import { createStore, applyDelta, storeFromRunFile, runFileParts, isRunFile } from './core.js';

export function createReplay(input, opts = {}) {
  const simKind = opts.sim ?? 'real';
  const fromFile = isRunFile(input);
  const store = fromFile ? storeFromRunFile(input) : createStore(input);
  const { scenario } = store;
  const listeners = new Set();
  const pending = new Map();
  let nextId = 1;
  let failure = null;

  const close = (message) => {
    failure = new Error(message);
    for (const p of pending.values()) p.reject(failure);
    pending.clear();
  };
  const fail = (message) => {
    console.error(`[replay] ${message}`);
    close(message);
  };

  const player = new Worker(new URL('./player-worker.js', import.meta.url), { type: 'module' });
  player.onerror = (e) => fail(`再生 Worker が失敗: ${e.message ?? e}`);
  player.onmessage = ({ data }) => {
    if (data.id === undefined) return fail(`再生 Worker が失敗: ${data.error}`);
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    if (data.ok) p.resolve(data.value);
    else p.reject(new Error(data.error));
  };
  player.postMessage({ type: 'init', scenario, sim: simKind });

  // 先行計算 Worker から再生 Worker へ MessageChannel で直接キーフレームを流さない：メインスレッドの
  // computedUntil と再生 Worker の手持ちが別経路で更新されると、範囲内の frameAt が再生 Worker 側で範囲外になりうる。
  const extendPlayer = (delta) => player.postMessage({
    type: 'extend',
    delta: { keyframes: delta.keyframes, computedUntil: delta.computedUntil, finalHash: delta.finalHash },
  });

  let precompute = null;
  if (fromFile) {
    extendPlayer(store);
  } else {
    precompute = new Worker(new URL('./precompute-worker.js', import.meta.url), { type: 'module' });
    precompute.onerror = (e) => fail(`先行計算 Worker が失敗: ${e.message ?? e}`);
    precompute.onmessage = ({ data }) => {
      if (data.type === 'error') return fail(`先行計算 Worker が失敗: ${data.error}`);
      applyDelta(store, data.delta);
      extendPlayer(data.delta);
      for (const cb of [...listeners]) cb(store.computedUntil);
    };
    precompute.postMessage({ type: 'start', scenario, sim: simKind });
  }

  const request = (message) => {
    if (failure) return Promise.reject(failure);
    const t = message.tick;
    if (!Number.isInteger(t) || t < 0 || t > store.computedUntil) {
      return Promise.reject(new RangeError(`tick ${t} は計算済みの範囲 0..${store.computedUntil} の外`));
    }
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      player.postMessage({ ...message, id });
    });
  };

  return {
    scenario,
    totalTicks: scenario.ticks,
    get computedUntil() { return store.computedUntil; },
    get done() { return store.done; },
    onProgress(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    frameAt: (tick) => request({ type: 'frame', tick }),
    inspect: (tick, id) => request({ type: 'inspect', tick, creatureId: id }),
    stats: () => store.stats,
    events: () => store.events,
    save: () => new Blob(runFileParts(store), { type: 'application/json' }),
    dispose() {
      precompute?.terminate();
      player.terminate();
      listeners.clear();
      close('dispose 済み');
    },
  };
}
