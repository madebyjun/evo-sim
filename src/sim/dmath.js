// Math.sin / cos / atan2 / log / exp / tanh を使わない：ECMAScript はこれらの丸めを規定しておらず、
// Node とブラウザで最下位ビットが違う。それがカオス的に増幅され、同じ seed でも生死が変わってしまう。
// ここでは IEEE 754 で結果が一意に決まる演算（+ - * / と Math.sqrt / round / floor）だけで組み立てる。

const LN2_HI = 6.93147180369123816490e-01;
const LN2_LO = 1.90821492927058770002e-10;
const INV_LN2 = 1.44269504088896338700e+00;
const PIO2_1 = 1.57079632673412561417e+00;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_3 = 2.02226624879595063154e-21;
const INV_PIO2 = 6.36619772367581382433e-01;
const PI = 3.141592653589793;
const PIO2 = 1.5707963267948966;
const PIO4 = 0.7853981633974483;
const TAN_PIO8 = 0.41421356237309503;
const SQRT2 = 1.4142135623730951;

const view = new DataView(new ArrayBuffer(8));

function pow2(k) {
  if (k > 1023) return Infinity;
  if (k < -1022) return pow2(k + 600) * pow2(-600);
  view.setUint32(0, (k + 1023) << 20);
  view.setUint32(4, 0);
  return view.getFloat64(0);
}

export function exp(x) {
  if (x !== x) return NaN;
  if (x > 709.78) return Infinity;
  if (x < -745.2) return 0;
  const k = Math.round(x * INV_LN2);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  let p = 1 / 6227020800;
  p = p * r + 1 / 479001600;
  p = p * r + 1 / 39916800;
  p = p * r + 1 / 3628800;
  p = p * r + 1 / 362880;
  p = p * r + 1 / 40320;
  p = p * r + 1 / 5040;
  p = p * r + 1 / 720;
  p = p * r + 1 / 120;
  p = p * r + 1 / 24;
  p = p * r + 1 / 6;
  p = p * r + 0.5;
  p = p * r + 1;
  p = p * r + 1;
  return p * pow2(k);
}

export function log(x) {
  if (x !== x || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let e = 0;
  if (x < 2.2250738585072014e-308) {
    x *= 18014398509481984;
    e = -54;
  }
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  e += ((hi >>> 20) & 0x7ff) - 1023;
  view.setUint32(0, (hi & 0x000fffff) | 0x3ff00000);
  let m = view.getFloat64(0);
  if (m > SQRT2) {
    m *= 0.5;
    e += 1;
  }
  const f = (m - 1) / (m + 1);
  const s = f * f;
  let p = 1 / 23;
  for (let n = 21; n >= 1; n -= 2) p = p * s + 1 / n;
  return e * LN2_HI + (e * LN2_LO + 2 * f * p);
}

function cosKernel(r) {
  const z = r * r;
  let p = 1 / 20922789888000;
  p = p * z - 1 / 87178291200;
  p = p * z + 1 / 479001600;
  p = p * z - 1 / 3628800;
  p = p * z + 1 / 40320;
  p = p * z - 1 / 720;
  p = p * z + 1 / 24;
  p = p * z - 0.5;
  return 1 + z * p;
}

function reduce(x) {
  const q = Math.round(x * INV_PIO2);
  const r = ((x - q * PIO2_1) - q * PIO2_2) - q * PIO2_3;
  return [r, ((q % 4) + 4) % 4];
}

export function sin(x) {
  if (!Number.isFinite(x)) return NaN;
  const [r, q] = reduce(x);
  if (q === 0) return sinPoly(r);
  if (q === 1) return cosKernel(r);
  if (q === 2) return -sinPoly(r);
  return -cosKernel(r);
}

export function cos(x) {
  if (!Number.isFinite(x)) return NaN;
  const [r, q] = reduce(x);
  if (q === 0) return cosKernel(r);
  if (q === 1) return -sinPoly(r);
  if (q === 2) return -cosKernel(r);
  return sinPoly(r);
}

function sinPoly(r) {
  const z = r * r;
  let p = -1 / 355687428096000;
  p = p * z + 1 / 1307674368000;
  p = p * z - 1 / 6227020800;
  p = p * z + 1 / 39916800;
  p = p * z - 1 / 362880;
  p = p * z + 1 / 5040;
  p = p * z - 1 / 120;
  p = p * z + 1 / 6;
  return r - r * z * p;
}

export function atan(x) {
  if (x !== x) return NaN;
  const neg = x < 0;
  let t = neg ? -x : x;
  let base = 0;
  let inv = false;
  if (t > 1) {
    t = 1 / t;
    inv = true;
  }
  if (t > TAN_PIO8) {
    t = (t - 1) / (t + 1);
    base = PIO4;
  }
  let a = base + atanSeries(t);
  if (inv) a = PIO2 - a;
  return neg ? -a : a;
}

function atanSeries(t) {
  const z = t * t;
  let p = 0;
  for (let n = 49; n >= 1; n -= 2) p = 1 / n - z * p;
  return t * p;
}

export function atan2(y, x) {
  if (x !== x || y !== y) return NaN;
  if (x === 0 && y === 0) return 0;
  if (x === 0) return y > 0 ? PIO2 : -PIO2;
  const a = atan(y / x);
  if (x > 0) return a;
  return y >= 0 ? a + PI : a - PI;
}

export function tanh(x) {
  if (x !== x) return NaN;
  if (x > 20) return 1;
  if (x < -20) return -1;
  const e = exp(2 * x);
  return (e - 1) / (e + 1);
}
