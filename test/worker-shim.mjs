import { Worker as NodeWorker, isMainThread, parentPort, workerData } from 'node:worker_threads';

if (isMainThread) {
  globalThis.Worker = class {
    constructor(url) {
      this.inner = new NodeWorker(new URL(import.meta.url), { workerData: { url: String(url) } });
      this.inner.on('message', (data) => this.onmessage?.({ data }));
      this.inner.on('error', (e) => this.onerror?.(e));
    }
    postMessage(message, transfer) { this.inner.postMessage(message, transfer); }
    terminate() { this.inner.terminate(); }
  };
} else {
  globalThis.self = globalThis;
  globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
  await import(workerData.url);
  // import より前に listener を付けない：付けた時点でポートが流れ始め、onmessage が未設定の間に届いた分を取りこぼす。
  parentPort.on('message', (data) => globalThis.onmessage?.({ data }));
}
