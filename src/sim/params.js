export const DEFAULT_PARAMS = Object.freeze({
  foodRate: 2,
  foodEnergy: 12,
  foodMax: 2000,
  initialFoodFraction: 0.1,
  foodPatches: 5,
  foodPatchRadius: 90,
  foodUniformFraction: 0.1,

  energyCapacity: 60,
  basalCost: 0.04,
  moveCost: 0.004,
  senseCost: 0.0002,
  toleranceCost: 0.001,
  speedCost: 0.003,
  stressCost: 1,
  overToleranceDrain: 0.012,

  maxTurn: 0.5,
  eatRadius: 1,
  eatRadiusPerSize: 5,
  mateDistance: 30,
  mateCooldown: 40,
  reproInvest: 0.5,
  growthCost: 0.2,

  juvenileAge: 100,
  elderAge: 2400,
  maxAge: 3000,
  elderSpeed: 0.6,
  elderDigest: 0.6,

  mutationScale: 0.1,
  hueMutationSd: 5,
  brainMutationRate: 0.15,
  brainMutationSd: 0.25,
  brainInitSd: 0.2,

  speciesInterval: 200,
  speciesThreshold: 4.5,
  speciesMinSize: 8,

  randomTempDeltaMax: 12,
  randomFamineFactorMin: 0.1,
  randomFamineFactorMax: 0.5,
  randomDurationMin: 1000,
  randomDurationMax: 4000,
  randomRadiusMin: 150,
  randomRadiusMax: 400,
});

export function resolveParams(overrides) {
  const p = { ...DEFAULT_PARAMS };
  if (overrides) {
    for (const k of Object.keys(overrides)) {
      if (!(k in DEFAULT_PARAMS)) throw new Error(`unknown scenario.params key: ${k}`);
      p[k] = overrides[k];
    }
  }
  return p;
}

export const HUE_SD = 104;

export function traitTable(scenario) {
  return [
    { mean: 1, sd: 0.15, min: 0.4, max: 3 },
    { mean: 2, sd: 0.4, min: 0.2, max: 6 },
    { mean: 60, sd: 15, min: 5, max: 150 },
    { mean: scenario.temperature.base, sd: 2, min: -60, max: 90 },
    { mean: 8, sd: 1.5, min: 1, max: 30 },
    { mean: 0.5, sd: 0.08, min: 0.2, max: 0.95 },
    { mean: 0.15, sd: 0.1, min: 0, max: 1 },
    { mean: 180, sd: HUE_SD, min: 0, max: 360 },
    { mean: 0, sd: 0, min: 0, max: 0 },
  ];
}
