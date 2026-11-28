import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadCreateSim, recordAll } from './core.js';

function runOne(createSim, scenario) {
  const sim = createSim(scenario);
  // batch 用の step ループを別に書かない：stats() を呼ぶ tick が Replay と同じでないと finalHash が Replay と一致しない。
  const store = recordAll(sim, scenario, { keyframes: false });
  const catastrophes = store.events.filter((e) => e.type === 'catastrophe');
  const extinction = store.events.find((e) => e.type === 'extinction') ?? null;
  // 個体数を数えるために stats() を追加で呼ばない：births/deaths がリセットされ、記録した統計の births/deaths が再生側とずれる。
  const finalPopulation = sim.frame().creatures.length;

  // 災害と同じ tick のサンプルは使わない：step の後に取られているので、すでに被害を含んでいる。
  const preCatastrophe = catastrophes.map((e) => {
    let before = store.stats[0];
    for (const s of store.stats) {
      if (s.tick >= e.tick) break;
      before = s;
    }
    return {
      tick: e.tick, type: e.spec.type, diversity: before.diversity, population: before.population,
      species: Object.keys(before.species).length,
    };
  });

  let minAfter = null;
  if (catastrophes.length) {
    minAfter = finalPopulation;
    for (const s of store.stats) if (s.tick >= catastrophes[0].tick && s.population < minAfter) minAfter = s.population;
  }

  return {
    seed: scenario.seed,
    survived: !extinction,
    extinctAt: extinction ? extinction.tick : null,
    preCatastrophe,
    minPopulationAfterFirstCatastrophe: minAfter,
    finalPopulation,
    finalHash: store.finalHash,
  };
}

function parseSeeds(spec) {
  const seeds = [];
  for (const part of spec.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`--seeds の書式が不正: ${part}`);
    const lo = Number(m[1]);
    const hi = m[2] === undefined ? lo : Number(m[2]);
    for (let s = lo; s <= hi; s++) seeds.push(s);
  }
  return seeds;
}

function parseArgs(argv) {
  const args = { sim: 'real', seeds: null, out: null, jobs: null, scenario: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (!(key in args) || key === 'scenario' || i + 1 >= argv.length) throw new Error(`不明な引数: ${a}`);
      args[key] = argv[++i];
    } else if (args.scenario === null) args.scenario = a;
    else throw new Error(`余分な引数: ${a}`);
  }
  if (!args.scenario || !args.seeds || !args.out) {
    throw new Error('使い方: node src/replay/batch.js <scenario.json> --seeds 1-50 --out out.json [--sim stub|real] [--jobs N]');
  }
  if (args.sim !== 'stub' && args.sim !== 'real') throw new Error(`--sim は stub か real: ${args.sim}`);
  return args;
}

function runPool(scenario, seeds, sim, jobs) {
  return new Promise((resolve, reject) => {
    const results = new Array(seeds.length);
    const workers = [];
    let next = 0;
    let finished = 0;
    const stop = (err) => {
      for (const w of workers) w.terminate();
      if (err) reject(err);
      else resolve(results);
    };
    for (let j = 0; j < jobs; j++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { scenario, sim } });
      workers.push(worker);
      let current = -1;
      const dispatch = () => {
        if (next >= seeds.length) return;
        current = next++;
        worker.postMessage(seeds[current]);
      };
      worker.on('message', (result) => {
        results[current] = result;
        finished++;
        process.stderr.write(`\r${finished}/${seeds.length}`);
        if (finished === seeds.length) stop(null);
        else dispatch();
      });
      worker.on('error', stop);
      dispatch();
    }
  });
}

if (isMainThread) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const scenario = JSON.parse(readFileSync(args.scenario, 'utf8'));
    const seeds = parseSeeds(args.seeds);
    if (!seeds.length) throw new Error('seed が 1 つも無い');
    const jobs = Math.max(1, Math.min(args.jobs ? Number(args.jobs) : availableParallelism(), seeds.length));
    const started = Date.now();
    const runs = await runPool(scenario, seeds, args.sim, jobs);
    writeFileSync(args.out, JSON.stringify({ scenario, runs }, null, 1));
    const survived = runs.filter((r) => r.survived).length;
    process.stderr.write(`\r${runs.length} 本（生存 ${survived}）を ${args.out} に書き出し。${jobs} 並列、${((Date.now() - started) / 1000).toFixed(1)} 秒\n`);
  } catch (e) {
    process.stderr.write(`\n${e?.stack ?? e}\n`);
    process.exit(1);
  }
} else {
  const createSim = await loadCreateSim(workerData.sim);
  parentPort.on('message', (seed) => parentPort.postMessage(runOne(createSim, { ...workerData.scenario, seed })));
}
