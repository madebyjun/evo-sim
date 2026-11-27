import './worker-shim.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createReplay } from '../src/replay/index.js';
import { loadCreateSim, recordAll, runFileParts, createPlayer } from '../src/replay/core.js';

const argv = process.argv.slice(2);
const simKind = argv.includes('--sim') ? argv[argv.indexOf('--sim') + 1] : 'stub';
const base = JSON.parse(readFileSync(new URL('../scenarios/default.json', import.meta.url), 'utf8'));
const scenario = { ...base, ticks: 3000, warmupTicks: 500, events: [{ tick: 1200, type: 'famine', factor: 0.2, duration: 300 }] };
const K = scenario.keyframeInterval;

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const frameDigest = (f) => digest(JSON.stringify({ ...f, food: Array.from(f.food) }));
const comparisons = [];
const eq = (what, expected, actual) => comparisons.push({ what, expected, actual, pass: expected === actual });

const createSim = await loadCreateSim(simKind);
const direct = recordAll(createSim(scenario), scenario);
const directText = runFileParts(direct).join('');
const directPlayer = createPlayer({ createSim, scenario });
directPlayer.extend(direct);
const expectedFrame = (t) => { directPlayer.seek(t); return frameDigest(directPlayer.frame()); };

const warnings = [];
console.warn = (m) => warnings.push(String(m));

const replay = createReplay(scenario, { sim: simKind });
const progress = [];
let early = null;
await new Promise((resolve) => {
  replay.onProgress((until) => {
    progress.push(until);
    if (!early && until > 0) early = { tick: until, frame: replay.frameAt(until) };
    if (replay.done) resolve();
  });
});
eq('進捗が単調に増える', true, progress.every((v, i) => i === 0 || v >= progress[i - 1]));
eq('完了時の computedUntil', scenario.ticks, replay.computedUntil);
eq(`計算途中に要求した frameAt(${early.tick})`, expectedFrame(early.tick), frameDigest(await early.frame));
eq('stats の件数', direct.stats.length, replay.stats().length);
eq('events の件数', direct.events.length, replay.events().length);

const script = [0, 1, 2, K - 1, K, K + 1, 2 * K + 9, 7, scenario.ticks, K, K];
for (const t of script) {
  const f = await replay.frameAt(t);
  eq(`frameAt(${t})`, expectedFrame(t), frameDigest(f));
  eq(`frameAt(${t}).food の型`, 'Float32Array', f.food.constructor.name);
}

const someId = (await replay.frameAt(K + 3)).creatures[0]?.id ?? -1;
directPlayer.seek(K + 3);
eq(`inspect(${K + 3}, ${someId})`, digest(JSON.stringify(directPlayer.inspect(someId))), digest(JSON.stringify(await replay.inspect(K + 3, someId))));
eq('存在しない id の inspect', null, await replay.inspect(K + 3, -12345));
eq('範囲外の frameAt', 'RangeError', await replay.frameAt(scenario.ticks + 1).then(() => 'resolve した', (e) => e.name));

const savedText = await replay.save().text();
eq('save() の全文が Worker を介さない記録と一致する', digest(directText), digest(savedText));
replay.dispose();

const reopened = createReplay(JSON.parse(savedText), { sim: simKind });
eq('RunFile から開いた直後の done', true, reopened.done);
eq('RunFile から開いた直後の computedUntil', scenario.ticks, reopened.computedUntil);
for (const t of [2 * K + 9, 2 * K + 10, 3, scenario.ticks, K]) {
  eq(`RunFile から開いた frameAt(${t})`, expectedFrame(t), frameDigest(await reopened.frameAt(t)));
}
eq('RunFile を保存し直した全文', digest(savedText), digest(await reopened.save().text()));
const afterDispose = reopened.frameAt(1);
reopened.dispose();
eq('dispose 時に未解決の frameAt', 'reject', await afterDispose.then(() => 'resolve', () => 'reject'));
eq('hash 食い違いの警告数', 0, warnings.length);

const failed = comparisons.filter((c) => !c.pass);
for (const c of failed) console.log(`FAIL ${c.what}: 期待 ${c.expected} / 実際 ${c.actual}`);
const outDir = new URL('./out/', import.meta.url);
mkdirSync(outDir, { recursive: true });
const outFile = new URL(`e2e-workers-${simKind}.json`, outDir);
writeFileSync(outFile, JSON.stringify({ sim: simKind, node: process.version, pass: failed.length === 0, progressMessages: progress.length, warnings, comparisons }, null, 1));
console.log(`${comparisons.length - failed.length}/${comparisons.length} 通過。結果: ${decodeURIComponent(outFile.pathname)}`);
process.exit(failed.length ? 1 : 0);
