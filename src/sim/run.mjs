import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createSim } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });
const scenario = JSON.parse(readFileSync(join(here, '../../scenarios/default.json'), 'utf8'));

const lines = [];
const say = (s = '') => {
  lines.push(s);
  console.log(s);
};
const report = { scenario: 'scenarios/default.json', seed: scenario.seed, checks: {} };
let failed = false;
const check = (name, ok, detail) => {
  report.checks[name] = { ok, ...detail };
  if (!ok) failed = true;
  say(`${ok ? 'OK  ' : 'FAIL'} ${name} ${JSON.stringify(detail)}`);
};

function forageCorrelation(sim) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, throttle = 0, all = 0;
  for (const c of sim.frame().creatures) {
    const d = sim.inspect(c.id);
    throttle += d.brainOutputs[1];
    all++;
    if (d.brainInputs[1] >= 1) continue;
    const x = d.brainInputs[0];
    const y = d.brainOutputs[0];
    n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  const den = Math.sqrt((sxx - (sx * sx) / n) * (syy - (sy * sy) / n));
  return { corr: n > 2 && den > 0 ? (sxy - (sx * sy) / n) / den : null, throttle: all ? throttle / all : null };
}

function runPlain(sc, snapshotTicks = []) {
  const sim = createSim(sc);
  const snaps = [];
  for (let t = 0; t < sc.ticks && !sim.extinct; t++) {
    sim.step();
    if (snapshotTicks.includes(sim.tick)) {
      snaps.push({ tick: sim.tick, hash: sim.hash(), json: JSON.stringify(sim.snapshot()) });
    }
  }
  return { finalHash: sim.hash(), endTick: sim.tick, extinct: sim.extinct, snaps };
}

function resumeFrom(sc, snap, restoreTwice) {
  const sim = createSim(sc);
  const parsed = JSON.parse(snap.json);
  sim.restore(parsed);
  const hashAtRestore = sim.hash();
  if (restoreTwice) {
    for (let i = 0; i < 300 && !sim.extinct; i++) sim.step();
    sim.stats();
    sim.frame();
    sim.restore(parsed);
  }
  while (sim.tick < sc.ticks && !sim.extinct) sim.step();
  return { hashAtRestore, finalHash: sim.hash() };
}

say(`# ① default.json（seed ${scenario.seed}）の推移。1000 tick ごと`);
const header = ['tick', 'pop', 'births', 'deaths', 'food', 'temp', 'size', 'maxSpeed', 'senseRange', 'tempOpt', 'tempTol', 'reproThr', 'choosy', 'diversity', 'species', 'corr(foodAngle,turn)', 'throttle'];
say(header.join('\t'));
const trajectory = [];
const eventLog = [];
const eventCounts = {};
const simA = createSim(scenario);
const tA = performance.now();
let popSum = 0;
while (simA.tick < scenario.ticks && !simA.extinct) {
  for (const e of simA.step()) {
    eventCounts[e.type] = (eventCounts[e.type] || 0) + 1;
    if (e.type !== 'speciation' && e.type !== 'speciesExtinct' && e.type !== 'refill') eventLog.push(e);
  }
  if (simA.tick % 1000 === 0 || simA.extinct) {
    const s = simA.stats();
    const f = forageCorrelation(simA);
    const T = s.traits;
    const row = [s.tick, s.population, s.births, s.deaths, s.foodCount, s.temperature.toFixed(1), T.size.mean.toFixed(3), T.maxSpeed.mean.toFixed(2), T.senseRange.mean.toFixed(1), T.tempOptimum.mean.toFixed(1), T.tempTolerance.mean.toFixed(1), T.reproThreshold.mean.toFixed(3), T.mateChoosiness.mean.toFixed(3), s.diversity.toFixed(2), Object.keys(s.species).length, f.corr === null ? '-' : f.corr.toFixed(2), f.throttle === null ? '-' : f.throttle.toFixed(2)];
    say(row.join('\t'));
    trajectory.push({ ...s, forage: f });
    popSum += s.population;
  }
}
const secA = (performance.now() - tA) / 1000;
const hashA = simA.hash();
say(`イベント: ${eventLog.map((e) => `${e.tick}:${e.type}${e.spec ? `(${e.spec.type}${e.type === 'catastrophe' ? `, killed ${e.killed}` : ''})` : ''}`).join(' ')}`);
say(`イベント件数: ${JSON.stringify(eventCounts)}`);
say(`終了 tick ${simA.tick} extinct ${simA.extinct} finalHash ${hashA}`);
report.trajectoryRun = { endTick: simA.tick, extinct: simA.extinct, finalHash: hashA, eventCounts, events: eventLog };
writeFileSync(join(outDir, 'trajectory.json'), JSON.stringify(trajectory));
writeFileSync(join(outDir, 'trajectory.tsv'), [header.join('\t'), ...lines.slice(2, 2 + trajectory.length)].join('\n') + '\n');

say('');
say('# ② 同じ seed の 2 回目（stats / frame / inspect を一切呼ばない）');
const snapshotTicks = [2500, 9999, 21037, 36011, 50500].filter((t) => t < scenario.ticks);
const runB = runPlain(scenario, snapshotTicks);
check('same-seed-final-hash', runB.finalHash === hashA && runB.endTick === simA.tick, { first: hashA, second: runB.finalHash });

say('');
say('# ③ snapshot → JSON 往復 → 新しい sim に restore → 最後まで step');
runB.snaps.forEach((snap, i) => {
  const r = resumeFrom(scenario, snap, i === 0);
  check(`restore@${snap.tick}`, r.hashAtRestore === snap.hash && r.finalHash === runB.finalHash, {
    snapshotBytes: snap.json.length,
    hashAtRestore: r.hashAtRestore === snap.hash,
    finalHash: r.finalHash,
    restoredTwice: i === 0,
  });
});
if (runB.snaps.length < snapshotTicks.length) say(`（tick ${runB.endTick} で全滅したため ${snapshotTicks.length - runB.snaps.length} 点は未実施）`);

say('');
say('# ③′ randomEvents を有効にした変種（default.json には無いため）');
const variant = { ...scenario, seed: scenario.seed + 1000, ticks: 16000, events: [], randomEvents: { ratePerTick: 1 / 2500, types: ['temperature', 'famine', 'cataclysm'] } };
const v1 = runPlain(variant, [6001, 11213]);
const v2 = runPlain(variant);
const vEvents = [];
{
  const s = createSim(variant);
  while (s.tick < variant.ticks && !s.extinct) for (const e of s.step()) if (e.type === 'catastrophe') vEvents.push(`${e.tick}:${e.spec.type}`);
}
say(`発生した乱数イベント: ${vEvents.join(' ') || 'なし'}`);
check('random-events-same-seed', v1.finalHash === v2.finalHash, { first: v1.finalHash, second: v2.finalHash, endTick: v1.endTick });
for (const snap of v1.snaps) {
  const r = resumeFrom(variant, snap, false);
  check(`random-events-restore@${snap.tick}`, r.hashAtRestore === snap.hash && r.finalHash === v1.finalHash, { finalHash: r.finalHash });
}
check('random-events-snapshot-has-active-event', v1.snaps.some((s) => JSON.parse(s.json).meta.active.length > 0), {
  activePerSnapshot: v1.snaps.map((s) => JSON.parse(s.json).meta.active.length),
});

say('');
say('# ③″ 補充（refill）が起きる変種（default.json では補充が 1 回も起きないため）');
const refillVariant = { ...scenario, seed: scenario.seed + 2000, ticks: 9000, events: [], initialPopulation: 10, minPopulation: 60, params: { ...scenario.params, foodRate: 0.3 } };
let refillEvents = 0;
{
  const s = createSim(refillVariant);
  while (s.tick < refillVariant.ticks && !s.extinct) for (const e of s.step()) if (e.type === 'refill') refillEvents++;
}
const r1 = runPlain(refillVariant, [1234, 4321]);
const r2 = runPlain(refillVariant);
check('refill-same-seed', refillEvents > 0 && r1.finalHash === r2.finalHash, { refillEvents, first: r1.finalHash, second: r2.finalHash, endTick: r1.endTick });
for (const snap of r1.snaps) {
  const r = resumeFrom(refillVariant, snap, false);
  check(`refill-restore@${snap.tick}`, r.hashAtRestore === snap.hash && r.finalHash === r1.finalHash, { finalHash: r.finalHash });
}

say('');
say('# ④ 速度');
const bench = { ...scenario, events: [], ticks: 20000, params: { ...scenario.params, foodRate: 2.8 } };
const simT = createSim(bench);
while (simT.tick < 14000 && !simT.extinct) simT.step();
let benchPop = 0;
let benchSamples = 0;
const t0 = performance.now();
const benchTicks = 6000;
for (let i = 0; i < benchTicks && !simT.extinct; i++) {
  simT.step();
  if (i % 500 === 0) {
    benchPop += simT.frame().creatures.length;
    benchSamples++;
  }
}
const sec = (performance.now() - t0) / 1000;
report.speed = {
  ticksPerSecond: Math.round(benchTicks / sec),
  meanPopulation: Math.round(benchPop / benchSamples),
  window: 'tick 14000-20000, イベントなし, foodRate 2.8（個体数を 300 前後にするため）',
  fullRunTicksPerSecond: Math.round(simA.tick / secA),
  fullRunMeanPopulation: Math.round(popSum / trajectory.length),
  node: process.version,
};
say(JSON.stringify(report.speed));

say('');
say(failed ? 'RESULT: FAIL' : 'RESULT: OK');
report.ok = !failed;
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(join(outDir, 'report.txt'), lines.join('\n') + '\n');
if (failed) process.exitCode = 1;
