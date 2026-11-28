// 契約：A（src/sim）・B（src/replay）・C（src/viewer）の境界。
// 実装はすべて素の ES Modules（JS）。型はこのファイルを JSDoc の import('...') で参照する。

// ───────── シナリオ ─────────

export type CatastropheSpec =
  | { tick: number; type: 'temperature'; delta: number; duration?: number } // duration 省略 = 恒久
  | { tick: number; type: 'famine'; factor: number; duration: number }       // 餌の再生速度に factor を掛ける
  | { tick: number; type: 'cataclysm'; x?: number; y?: number; radius: number }; // 範囲内の個体と餌を即消滅。x・y を省くと、その時点で最も個体の多い餌場の中心。SimEvent の spec には決まった座標が入る

export interface Scenario {
  seed: number;                 // uint32
  ticks: number;                // 総 tick 数
  world: { width: number; height: number }; // トーラス
  keyframeInterval: number;     // B がこの間隔で snapshot を記録
  statsInterval: number;        // A の stats() をこの間隔で B が記録
  initialPopulation: number;
  warmupTicks: number;          // この tick 未満のみ、個体数が minPopulation を割ったらランダム個体を補充
  minPopulation: number;
  temperature: { base: number; seasonAmplitude: number; seasonPeriod: number };
  events: CatastropheSpec[];
  randomEvents?: { ratePerTick: number; types: CatastropheSpec['type'][] }; // 発生判定は sim の PRNG で行う
  params?: Record<string, number>; // A のチューニング用パラメータの上書き。キーは A が定義し CONTRACT.md の付録に列挙
}

// ───────── 遺伝子 ─────────

export const TRAIT_NAMES: readonly [
  'size', 'maxSpeed', 'senseRange', 'tempOptimum', 'tempTolerance',
  'reproThreshold', 'mateChoosiness', 'colorHue', 'diet',
];
export type TraitName = typeof TRAIT_NAMES[number];
// diet: 0 = 草食, 1 = 肉食。現段階では常に 0（突然変異させない）。

export const BRAIN_INPUTS: readonly [
  'foodAngle', 'foodDist', 'mateAngle', 'mateDist',
  'otherAngle', 'otherDist', 'otherSizeRatio', 'otherColorDiff',
  'energy', 'tempStress',
];
export const BRAIN_HIDDEN: 6;
export const BRAIN_OUTPUTS: readonly ['turn', 'throttle'];
export const BRAIN_WEIGHT_COUNT: 80;

export interface Genome {
  traits: Record<TraitName, number>;
  brain: number[]; // (10+1)*6 + (6+1)*2 = 80 個。バイアス込み、入力→隠れ→出力の行優先
}

// ───────── 描画用フレーム ─────────

export type LifeStage = 'juvenile' | 'adult' | 'elder';

export interface CreatureView {
  id: number;
  x: number; y: number; heading: number; // ラジアン
  size: number;
  energy: number;       // 0..1（最大エネルギー比）
  age: number;          // tick
  stage: LifeStage;
  species: number;
  hue: number;          // 0..360。traits.colorHue
  diet: number;
}

export interface Frame {
  tick: number;
  temperature: number;
  foodRegrowthFactor: number;   // 飢饉中は < 1
  food: Float32Array;           // [x0, y0, x1, y1, ...]
  creatures: CreatureView[];
}

export interface CreatureDetail {
  id: number;
  genome: Genome;
  generation: number;
  parents: [number, number] | null; // 初期個体・補充個体は null
  children: number;
  species: number;
  brainInputs: number[];  // 直近 step の値。BRAIN_INPUTS 順
  brainOutputs: number[]; // BRAIN_OUTPUTS 順
}

// ───────── 統計・イベント ─────────

export interface TraitStat { mean: number; sd: number }

export interface StatsSample {
  tick: number;
  population: number;
  births: number;        // 前回サンプルからの累計
  deaths: number;
  temperature: number;
  foodCount: number;
  traits: Record<TraitName, TraitStat>;
  diversity: number;     // 遺伝子距離の平均（標本抽出で可）。定義は CONTRACT.md
  species: Record<number, number>; // speciesId → 個体数
}

export type SimEvent =
  | { tick: number; type: 'catastrophe'; spec: CatastropheSpec; killed: number }
  | { tick: number; type: 'catastropheEnd'; spec: CatastropheSpec }
  | { tick: number; type: 'speciation'; species: number; parent: number }
  | { tick: number; type: 'speciesExtinct'; species: number }
  | { tick: number; type: 'refill'; count: number }
  | { tick: number; type: 'extinction' }; // 全滅。以後 step() は何もしない

// ───────── 契約① Sim API（A が実装、B が使う） ─────────

export type Snapshot = unknown; // A が定義。JSON.stringify 可能であること（PRNG 状態を含む）

export interface Sim {
  readonly tick: number;
  readonly extinct: boolean;
  step(): SimEvent[];
  snapshot(): Snapshot;
  restore(s: Snapshot): void;
  frame(): Frame;
  stats(): StatsSample;
  inspect(id: number): CreatureDetail | null;
  hash(): string; // 状態全体の決定論的ハッシュ
}
// export function createSim(scenario: Scenario): Sim;  ← src/sim/index.js

// ───────── 契約② Replay API（B が実装、C が使う） ─────────

export interface RunFile {
  version: 1;
  scenario: Scenario;
  computedUntil: number;
  keyframes: { tick: number; snapshot: Snapshot }[];
  stats: StatsSample[];
  events: SimEvent[];
  finalHash: string | null; // 計算完了時のみ
}

export interface Replay {
  readonly scenario: Scenario;
  readonly totalTicks: number;
  readonly computedUntil: number;      // この tick まではシーク可能。初期値 -1
  readonly done: boolean;
  onProgress(cb: (computedUntil: number) => void): () => void; // 戻り値で購読解除
  frameAt(tick: number): Promise<Frame>; // tick <= computedUntil。連番呼び出しは 1 step 分のコストであること
  inspect(tick: number, id: number): Promise<CreatureDetail | null>;
  stats(): StatsSample[];  // 計算済み分
  events(): SimEvent[];
  save(): Blob;            // RunFile の JSON
  dispose(): void;
}
// export function createReplay(input: Scenario | RunFile, opts?: { sim?: 'real' | 'stub' }): Replay;  ← src/replay/index.js

// ───────── バッチ（B、Node） ─────────

export interface BatchRunResult {
  seed: number;
  survived: boolean;               // 最終 tick まで extinction が起きなかった
  extinctAt: number | null;
  preCatastrophe: { tick: number; type: CatastropheSpec['type']; diversity: number; population: number; species: number }[];
  minPopulationAfterFirstCatastrophe: number | null; // 災害が 0 件なら null
  finalPopulation: number;
  finalHash: string;
}
export interface BatchResult { scenario: Scenario; runs: BatchRunResult[] }
