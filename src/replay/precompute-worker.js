import { createRecorder, loadCreateSim } from './core.js';

const CHUNK_MS = 50;

self.onmessage = async ({ data }) => {
  try {
    const createSim = await loadCreateSim(data.sim);
    const recorder = createRecorder(createSim(data.scenario), data.scenario);
    // setTimeout で区切って譲らない：この Worker は start 以外のメッセージを受け取らず（中断は terminate）、
    // postMessage は同期ループの途中でも相手に届くので、譲っても遅くなるだけ。
    while (!recorder.done) {
      const deadline = performance.now() + CHUNK_MS;
      const delta = recorder.run(() => performance.now() >= deadline);
      self.postMessage({ type: 'delta', delta });
    }
  } catch (e) {
    self.postMessage({ type: 'error', error: String(e?.stack ?? e) });
  }
};
