export const TRAIT_NAMES = Object.freeze([
  'size', 'maxSpeed', 'senseRange', 'tempOptimum', 'tempTolerance',
  'reproThreshold', 'mateChoosiness', 'colorHue', 'diet',
]);

export const BRAIN_INPUTS = Object.freeze([
  'foodAngle', 'foodDist', 'mateAngle', 'mateDist',
  'otherAngle', 'otherDist', 'otherSizeRatio', 'otherColorDiff',
  'energy', 'tempStress',
]);
export const BRAIN_HIDDEN = 6;
export const BRAIN_OUTPUTS = Object.freeze(['turn', 'throttle']);
export const BRAIN_WEIGHT_COUNT =
  (BRAIN_INPUTS.length + 1) * BRAIN_HIDDEN + (BRAIN_HIDDEN + 1) * BRAIN_OUTPUTS.length;
