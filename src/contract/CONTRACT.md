# 契約

型は [types.d.ts](types.d.ts)、実行時定数は [constants.js](constants.js)。ここには型で表せない取り決めを書く。

## 配置と所有

| 担当 | ディレクトリ | 公開するもの |
|---|---|---|
| A シミュ核 | `src/sim/` | `src/sim/index.js` の `createSim(scenario)` |
| B 記録・再生 | `src/replay/`, `test/` | `src/replay/index.js` の `createReplay(input, opts)`、`src/replay/batch.js`（Node CLI）、`src/replay/stub-sim.js` |
| C ビューア | `index.html`, `src/viewer/` | ブラウザ UI。`src/viewer/mock-replay.js` |
| 共有（読み取り専用） | `src/contract/`, `scenarios/` | — |

- 他人のディレクトリと `src/contract/` は編集しない。契約の変更が必要なら、実装で回避せず報告に「契約変更の提案」として書く。
- ビルド工程なし。素の ES Modules（ルートの `package.json` で `"type": "module"`）。ブラウザでは `python3 -m http.server` などで配信する。A と B のコアは Node（v20 以上）でもそのまま動くこと（DOM や Worker に依存しない）。
- 外部依存は原則なし。C がグラフ描画ライブラリを使うなら CDN から版を固定して読み込む。

## 決定論（A の責任、B が依存する）

- 乱数は seed 付きの自前 PRNG（例：mulberry32 / sfc32）のみ。`Math.random`、`Date`、`performance.now` は使わない。
- 反復順序は配列の添字順か id 順。`Map` / `Set` の挿入順に依存してよいのは、挿入自体が決定論的な場合だけ。
- `restore(snapshot)` の直後の状態は、snapshot を取った時点の状態と完全に同一（PRNG 状態、id カウンタ、イベントの進行中状態、統計の累積カウンタを含む）。つまり「0 から t まで続けて step」と「t₀ の snapshot を restore して t まで step」で `hash()` が一致する。
- `Math.sin` / `cos` / `atan2` / `log` / `exp` / `tanh` / `pow` は使わず、`src/sim/dmath.js` を使う。ECMAScript はこれらの丸めを規定しておらず、Node とブラウザで最下位ビットが違い、それが増幅されて同じ seed でも生死が変わるため（実測：seed 1 が Node では生存、ブラウザでは全滅）。`+ - * /`、`Math.sqrt` / `round` / `floor` / `abs` / `min` / `max` / `imul` は IEEE 754 で結果が一意なので使ってよい。これにより、Node のバッチ結果・ブラウザの再生・別ブラウザで開いた RunFile の hash が一致する。B は hash の不一致を警告として扱う。
- `hash()` は `births` / `deaths` カウンタを含まない（snapshot には含める）。`stats()` を呼ぶ記録用 sim と呼ばない再生用 sim で hash を一致させるため。
- `snapshot()` は状態を変えない。

## Sim の意味論

- `step()` は tick を 1 進め、その tick に起きた `SimEvent[]` を返す。`extinct` になった後は空配列を返し、tick も進めない。
- `stats()` は呼び出し時点の状態から `StatsSample` を作る。`births` / `deaths` は前回 `stats()` 呼び出しからの累計で、呼び出しによってリセットされる（このカウンタも snapshot に含める）。
- `diversity`：個体の遺伝子ベクトル（traits を各 trait の初期分布 sd で正規化したもの＋brain 重み）間のユークリッド距離の平均。個体数が 64 を超える場合は PRNG を使わない決定論的な標本（例：id 順に等間隔で 64 体）でよい。stats() が PRNG を消費すると、統計の記録間隔によって結果が変わってしまうため。
- `species`：A が遺伝子距離でクラスタリングして付ける id。前回のクラスタと対応付けて id を引き継ぎ、新しく分かれたら `speciation`、0 体になったら `speciesExtinct` を出す。再クラスタリングは `statsInterval` とは独立に A が決めた間隔で行う（統計の記録間隔で結果が変わらないように）。
- 補充（refill）は `tick < warmupTicks` の間だけ。以後の全滅は `extinction` で確定。
- 世界はトーラス。距離と角度の計算はすべて折り返しを考慮する。
- 色相（`colorHue`）は円環量として扱う。遺伝子距離は短い方の弧、`TraitStat` の mean / sd は円周統計（mean は 0..360、sd は度）。
- 個体数 0 のときの `StatsSample.traits` は mean・sd ともに 0。ビューアは population 0 のサンプルを形質グラフから除く。
- `CreatureView.size` は無次元（初期分布の平均が 1）。juvenile は 0.5→1 倍に成長した値。世界単位の体の半径は `eatRadiusPerSize × size`。
- 温度 = `base + seasonAmplitude * sin(2π tick / seasonPeriod) + 進行中の temperature イベントの delta の合計`。

## 脳

- 入力は `BRAIN_INPUTS` の順。角度は自分の向きからの相対角を `[-1,1]`（÷π）に、距離は `senseRange` で割って `[0,1]` にする。感知範囲内に対象がいなければ角度 0・距離 1。
- `mate*` は交配可能な成体の他個体（性別は持たない）。`other*` は種類を問わない最寄りの他個体（捕食を入れたときの獲物／天敵の手がかり）。
- `otherSizeRatio = (相手 − 自分) / (相手 + 自分)`（[-1,1]）、`otherColorDiff = 色相差 / 180`（[0,1]）。対象がいなければともに 0。
- `tempStress = min(1, |温度 - tempOptimum| / tempTolerance)`。
- 隠れ層 tanh、出力：`turn` は tanh（`[-1,1]`、最大旋回角を掛ける）、`throttle` はシグモイド（`[0,1]`、maxSpeed を掛ける）。
- 重みの並び：隠れ層の各ユニット j について `[w_j0..w_j9, b_j]`、続いて出力の各ユニット k について `[w_k0..w_k5, b_k]`。

## Replay の意味論

- `computedUntil` の初期値は -1（何も計算していない）。最初の進捗で 0 以上になり、そこから `frameAt(0)` が有効になる。RunFile から作ったときは最初から `done = true` で、`onProgress` は呼ばれない。
- `frameAt(t)` は `0 <= t <= computedUntil` のときだけ有効。範囲外は reject。
- 全滅したら `computedUntil = ticks`、`done = true` にする。全滅 tick より後の `frameAt(t)` は全滅時点の Frame を返す（`frame.tick` は全滅 tick）。stats は全滅 tick で終わる。途中保存の RunFile（`done` でも `computedUntil < ticks`）と区別するため。
- 「大きく飛ぶ」の境目は固定しない。B が「飛ばす tick 数 × step 時間」と「restore 時間」を実測で比べて決める。
- `stats()` / `events()` は B が保持する配列そのものを返す。呼び出し側は変更しない。
- 同じ t、または t+1, t+2… と連番で呼ばれたときは、再生用の sim を保持して前進させるだけにする（キーフレームからやり直さない）。後ろに戻るか大きく飛ぶときだけ、直前のキーフレームから restore する。
- 先行計算（キーフレームと統計の記録）と再生（frameAt）は別の Worker で行う。再生が先行計算を待たせないようにするため。
- `opts.sim === 'stub'` のときは `stub-sim.js` を使う。stub は Sim API を満たし、決定論的にランダムウォークするだけの実装。

## ビューアが前提にしてよいこと

- 個体数は最大 1,000 程度、餌は最大 3,000 程度。
- `stats()` と `events()` は計算が進むにつれて長くなる。`onProgress` で再取得する。
- `?mock` 付きで開いたら `mock-replay.js` を使う。何も付けなければ本物の `createReplay`。

## 付録：`Scenario.params` のキー

A が定義して追記する（A はこの節に限り編集してよい）。

既定値は `src/sim/params.js` の `DEFAULT_PARAMS`。未知のキーを渡すと `createSim` が例外を投げる。

| キー | 既定値 | 意味 |
|---|---|---|
| `foodRate` | 2 | 1 tick に湧く餌の個数（飢饉の factor が掛かる） |
| `foodEnergy` | 12 | 餌 1 個のエネルギー |
| `foodMax` | 2000 | 餌の総数の上限。餌場ごと・一様分に按分する |
| `initialFoodFraction` | 0.1 | 開始時に置く餌 = これ × foodMax。少ないほど早く餌が制約になり、餌探索への選択が早く始まる |
| `foodPatches` | 5 | 餌場の数。位置は seed だけで決まる |
| `foodPatchRadius` | 90 | 餌場の広がり（2 次元ガウスの sd） |
| `foodUniformFraction` | 0.1 | 餌場の外に一様に湧く割合 |
| `energyCapacity` | 60 | 最大エネルギー = これ × size |
| `basalCost` | 0.04 | 基礎代謝 = これ × 体の大きさ ／tick |
| `moveCost` | 0.004 | 移動コスト = これ × 体の大きさ × 速度² |
| `senseCost` | 0.0002 | senseRange 1 あたりの維持コスト |
| `toleranceCost` | 0.001 | tempTolerance 1 あたりの維持コスト |
| `speedCost` | 0.003 | maxSpeed 1 あたりの維持コスト |
| `stressCost` | 1 | 代謝の合計に (1 + これ × tempStress²) を掛ける |
| `overToleranceDrain` | 0.012 | 耐性の外での追加消耗 = これ × (\|温度−最適\|/耐性 − 1) × 最大エネルギー ／tick |
| `maxTurn` | 0.5 | 1 tick の最大旋回角（ラジアン） |
| `eatRadius` | 1 | 餌に届く距離 = これ + `eatRadiusPerSize` × 体の大きさ |
| `eatRadiusPerSize` | 5 | 同上 |
| `mateDistance` | 30 | 交配が成立する距離 |
| `mateCooldown` | 40 | 交配後、次に交配できるまでの tick |
| `growthCost` | 0.2 | 幼体期に成長のため追加で払う総量 = これ × 最大エネルギー（juvenileAge で均等割り）。初期エネルギーの少ない子が育たないので、繁殖しきい値が下限に張り付かない |
| `reproInvest` | 0.5 | 親 1 体が子に渡す量 = これ × reproThreshold × 最大エネルギー |
| `juvenileAge` | 100 | この tick 未満は juvenile（交配不可、体は 0.5→1 倍に成長） |
| `elderAge` | 2400 | この tick 以上は elder（交配不可） |
| `maxAge` | 3000 | 寿命 |
| `elderSpeed` | 0.6 | elder の速度倍率 |
| `elderDigest` | 0.6 | elder が餌から得るエネルギーの倍率 |
| `mutationScale` | 0.1 | 形質の突然変異 sd = これ × 初期分布 sd |
| `hueMutationSd` | 5 | colorHue の突然変異 sd（度） |
| `brainMutationRate` | 0.15 | 脳の重み 1 個が変異する確率 |
| `brainMutationSd` | 0.25 | 脳の重みの突然変異 sd |
| `brainInitSd` | 0.2 | 初期個体・補充個体の脳の重みの sd |
| `speciesInterval` | 200 | 種の再クラスタリング間隔（tick） |
| `speciesThreshold` | 4.5 | この遺伝子距離以内の個体を同じ種につなぐ（単連結） |
| `speciesMinSize` | 8 | これ未満のかたまりには新しい種 id を与えない |
| `randomTempDeltaMax` | 12 | randomEvents の temperature：\|delta\| は この 0.5〜1 倍、符号はランダム |
| `randomFamineFactorMin` / `Max` | 0.1 / 0.5 | randomEvents の famine の factor の範囲 |
| `randomDurationMin` / `Max` | 1000 / 4000 | randomEvents の temperature・famine の duration の範囲 |
| `randomRadiusMin` / `Max` | 150 / 400 | randomEvents の cataclysm の半径の範囲（中心は一様） |
