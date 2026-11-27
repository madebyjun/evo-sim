import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  loadCreateSim, begin, advance, createRecorder, createStore, applyDelta, recordAll,
  runFileParts, storeFromRunFile, createPlayer,
} from '../src/replay/core.js';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const simKind = arg('sim', 'stub');
const scenarioPath = arg('scenario', null);
const ticks = Number(arg('ticks', '6000'));

const base = JSON.parse(readFileSync(scenarioPath ?? new URL('../scenarios/default.json', import.meta.url), 'utf8'));
const scale = ticks / base.ticks;
const scaled = (v) => Math.max(1, Math.round(v * scale));
const scenario = {
  ...base,
  ticks,
  warmupTicks: Math.round(base.warmupTicks * scale),
  events: base.events.map((e) => ({ ...e, tick: scaled(e.tick), ...(e.duration == null ? {} : { duration: scaled(e.duration) }) })),
};
const K = scenario.keyframeInterval;
const T = scenario.ticks;

const createSim = await loadCreateSim(simKind);
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const runFileText = (store) => runFileParts(store).join('');

const checks = [];
const check = (name, comparisons, extra = {}) => {
  const pass = comparisons.every((c) => c.pass);
  checks.push({ name, pass, ...extra, comparisons });
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}（${comparisons.length} 件）`);
  for (const c of comparisons) if (!c.pass) console.log(`     ${c.what}: 期待 ${c.expected} / 実際 ${c.actual}`);
};
const eq = (what, expected, actual) => ({ what, expected, actual, pass: expected === actual });
const oneOf = (what, allowed, actual) => ({ what, expected: allowed.join('|'), actual, pass: allowed.includes(actual) });

function baseline(sc, targets) {
  const sim = createSim(sc);
  const hashes = new Map();
  begin(sim);
  if (targets.has(0)) hashes.set(0, sim.hash());
  while (sim.tick < sc.ticks && !sim.extinct) {
    advance(sim, sc);
    if (targets.has(sim.tick)) hashes.set(sim.tick, sim.hash());
  }
  const finalTick = sim.tick;
  const finalHash = sim.hash();
  return { finalTick, finalHash, at: (t) => (t > finalTick ? finalHash : hashes.get(t)) };
}

function playerFor(store, warnings) {
  const player = createPlayer({ createSim, scenario: store.scenario, now: () => performance.now(), warn: (m) => warnings.push(m) });
  player.extend(store);
  return player;
}

function floorKeyframe(store, t) {
  let tick = -1;
  for (const k of store.keyframes) if (k.tick <= t) tick = k.tick;
  return tick;
}

function allowedModes(store, prev, t, endTick) {
  if (prev === null) return ['restore'];
  if (t === prev || (prev >= endTick && t > prev)) return ['hold'];
  if (t < prev) return ['restore'];
  if (t === prev + 1 || floorKeyframe(store, t) <= prev) return ['forward'];
  return ['forward', 'restore'];
}

function seekAll(label, store, script, ref) {
  const warnings = [];
  const player = playerFor(store, warnings);
  const comparisons = [];
  const seeks = [];
  let prev = null;
  for (const t of script) {
    const info = player.seek(t);
    seeks.push({ t, ...info });
    comparisons.push(eq(`hash@${t}（${info.mode}、${info.from} から ${info.steps} step）`, ref.at(t), player.hash()));
    comparisons.push(oneOf(`シークの方法@${t}（直前 ${prev}）`, allowedModes(store, prev, t, ref.finalTick), info.mode));
    prev = Math.min(t, ref.finalTick);
  }
  comparisons.push(eq('hash 食い違いの警告数', 0, warnings.length));
  check(label, comparisons, { seeks, costs: player.costs(), warnings });
  return player;
}

const script = [
  0, 1, 2, 3, K - 1, K, K + 1, K + 2, 2 * K + 7, 2 * K + 8, 5, K, K, K - 1, 3 * K, 3 * K, T, T - 1, T,
  4 * K + 3, 2 * K + 1, 2 * K, 2 * K + 3, 2 * K, 0, T - K, T - K + 1, T - K + 2, 7 * K + 11, 7 * K + 12, 1,
].filter((t) => t >= 0 && t <= T);
const ref = baseline(scenario, new Set(script));

const storeA = recordAll(createSim(scenario), scenario);
const storeB = recordAll(createSim(scenario), scenario);
const textA = runFileText(storeA);

check('同じ seed の 2 回の実行が一致する', [
  eq('finalHash', storeA.finalHash, storeB.finalHash),
  eq('RunFile 全文の sha256', digest(textA), digest(runFileText(storeB))),
]);

check('記録の finalHash が、記録を介さない連続 step と一致する', [
  eq('finalHash', ref.finalHash, storeA.finalHash),
  eq('computedUntil', T, storeA.computedUntil),
  eq('done', true, storeA.done),
]);

{
  const expected = [];
  for (let t = 0; t <= ref.finalTick; t += scenario.statsInterval) expected.push(t);
  const actual = storeA.stats.map((s) => s.tick);
  const expectedKf = [];
  for (let t = 0; t <= ref.finalTick; t += K) expectedKf.push(t);
  check('stats は statsInterval ごとに 1 回ずつ、キーフレームは keyframeInterval ごとに記録される', [
    eq('stats の tick 列', expected.join(','), actual.join(',')),
    eq('キーフレームの tick 列', expectedKf.join(','), storeA.keyframes.map((k) => k.tick).join(',')),
  ]);
}

{
  const chunked = createStore(scenario);
  const recorder = createRecorder(createSim(scenario), scenario);
  let chunks = 0;
  while (!recorder.done) {
    let n = 0;
    applyDelta(chunked, recorder.run(() => ++n >= 137));
    chunks++;
  }
  check('小分けに記録しても一括の記録と同じ RunFile になる', [
    eq('RunFile 全文の sha256', digest(textA), digest(runFileText(chunked))),
  ], { chunks });
}

const livePlayer = seekAll('連続 step の hash と、キーフレームから再計算した hash が一致する（記録直後）', storeA, script, ref);

const roundTripped = storeFromRunFile(JSON.parse(textA));
check('RunFile を JSON 経由で往復させても内容が変わらない', [
  eq('再シリアライズした全文の sha256', digest(textA), digest(runFileText(roundTripped))),
  eq('finalHash', storeA.finalHash, roundTripped.finalHash),
]);
seekAll('連続 step の hash と、キーフレームから再計算した hash が一致する（JSON 往復後の RunFile）', roundTripped, script, ref);

{
  const cut = 2 * K + 123;
  const partial = createStore(scenario);
  const recorder = createRecorder(createSim(scenario), scenario);
  let n = 0;
  applyDelta(partial, recorder.run(() => ++n >= cut));
  const reloaded = storeFromRunFile(JSON.parse(runFileText(partial)));
  const warnings = [];
  const player = playerFor(reloaded, warnings);
  const comparisons = [eq('computedUntil', cut, reloaded.computedUntil), eq('finalHash', null, reloaded.finalHash)];
  const partialRef = baseline(scenario, new Set([cut, 2 * K, K + 1]));
  for (const t of [cut, K + 1, 2 * K, cut]) {
    player.seek(t);
    comparisons.push(eq(`hash@${t}`, partialRef.at(t), player.hash()));
  }
  let outcome = 'reject されなかった';
  try { player.seek(cut + 1); } catch (e) { outcome = e.name; }
  comparisons.push(eq(`seek(${cut + 1})（計算済みの範囲外）`, 'RangeError', outcome));
  comparisons.push(eq('hash 食い違いの警告数', 0, warnings.length));
  check('計算途中で保存した RunFile は computedUntil までシークでき、その先は拒否される', comparisons);
}

{
  const tampered = JSON.parse(textA);
  tampered.keyframes[2].snapshot = tampered.keyframes[1].snapshot;
  const warnings = [];
  const player = playerFor(storeFromRunFile(tampered), warnings);
  for (const t of [2 * K - 40, 5, 2 * K - 30, 9, 2 * K - 2, 2 * K - 1, 2 * K]) player.seek(t);
  check('キーフレームの中身が再計算と食い違うと警告が出る', [
    { what: `tick ${2 * K} のキーフレームを差し替えたときの警告数`, expected: '>= 1', actual: warnings.length, pass: warnings.length >= 1 },
  ], { warnings });
}

{
  const sim = createSim(scenario);
  const t0 = K + 17;
  const t1 = K + 240;
  const directRef = baseline(scenario, new Set([t0, t1]));
  begin(sim);
  while (sim.tick < t0) advance(sim, scenario);
  const snap = sim.snapshot();
  const frozen = JSON.stringify(snap);
  const comparisons = [eq(`snapshot 直後の hash@${t0}`, directRef.at(t0), sim.hash())];
  for (let round = 1; round <= 2; round++) {
    sim.restore(snap);
    comparisons.push(eq(`restore ${round} 回目の直後の hash@${t0}`, directRef.at(t0), sim.hash()));
    while (sim.tick < t1) advance(sim, scenario);
    comparisons.push(eq(`restore ${round} 回目から step した hash@${t1}`, directRef.at(t1), sim.hash()));
    comparisons.push(eq(`restore ${round} 回目の後も snapshot が書き換わっていない`, digest(frozen), digest(JSON.stringify(snap))));
  }
  check('sim の snapshot は JSON を経由しなくても独立している（同じ snapshot を 2 回 restore）', comparisons);
}

{
  const E = K + 123;
  const doomed = {
    ...scenario,
    ticks: 3 * K,
    warmupTicks: Math.min(scenario.warmupTicks, 200),
    events: [{ tick: E, type: 'cataclysm', x: 0, y: 0, radius: 1e9 }],
  };
  delete doomed.randomEvents;
  const doomScript = [E - 1, E, E + 1, 3 * K, K, 3 * K, 0, 2 * K + 5, E - 2];
  const doomRef = baseline(doomed, new Set(doomScript));
  const store = storeFromRunFile(JSON.parse(runFileText(recordAll(createSim(doomed), doomed))));
  const extinction = store.events.find((e) => e.type === 'extinction');
  check('全滅しても記録が終わり、最後の tick までシークできる', [
    eq('extinction イベントの tick', E, extinction ? extinction.tick : null),
    eq('連続 step が止まった tick', E, doomRef.finalTick),
    eq('done', true, store.done),
    eq('computedUntil', doomed.ticks, store.computedUntil),
    eq('finalHash', doomRef.finalHash, store.finalHash),
  ]);
  const player = seekAll('全滅をまたぐシークでも hash が一致する', store, doomScript, doomRef);
  player.seek(3 * K);
  const frame = player.frame();
  check('全滅後の tick のフレームは全滅時点の状態を返す', [
    eq('frame.tick', E, frame.tick),
    eq('frame.creatures.length', 0, frame.creatures.length),
  ]);
}

const failed = checks.filter((c) => !c.pass);
const outDir = new URL('./out/', import.meta.url);
mkdirSync(outDir, { recursive: true });
const outFile = new URL(`e2e-${simKind}.json`, outDir);
writeFileSync(outFile, JSON.stringify({
  sim: simKind,
  node: process.version,
  pass: failed.length === 0,
  scenario,
  recorded: { keyframes: storeA.keyframes.length, stats: storeA.stats.length, events: storeA.events.length, runFileBytes: textA.length },
  seekCosts: livePlayer.costs(),
  checks,
}, null, 1));
console.log(`${checks.length - failed.length}/${checks.length} 通過。結果: ${decodeURIComponent(outFile.pathname)}`);
process.exit(failed.length ? 1 : 0);
