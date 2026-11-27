import { createPlayer, loadCreateSim } from './core.js';

let player = null;
let chain = Promise.resolve();

const handlers = {
  async init({ scenario, sim }) {
    player = createPlayer({ createSim: await loadCreateSim(sim), scenario, now: () => performance.now() });
  },
  extend({ delta }) {
    player.extend(delta);
  },
  frame({ tick }) {
    player.seek(tick);
    const f = player.frame();
    // sim が返した food をそのまま transfer しない：sim が内部バッファのビューを返していた場合、
    // transfer すると sim 側のバッファが切り離されて壊れる。
    const food = f.food.slice();
    return { value: { ...f, food }, transfer: [food.buffer] };
  },
  inspect({ tick, creatureId }) {
    player.seek(tick);
    return { value: player.inspect(creatureId), transfer: [] };
  },
};

self.onmessage = ({ data }) => {
  chain = chain.then(async () => {
    try {
      const result = await handlers[data.type](data);
      if (data.id !== undefined) self.postMessage({ id: data.id, ok: true, value: result.value }, result.transfer);
    } catch (e) {
      self.postMessage({ id: data.id, ok: false, error: String(e?.message ?? e) });
    }
  });
};
