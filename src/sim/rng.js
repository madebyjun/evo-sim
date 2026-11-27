import * as dm from './dmath.js';
export function createRng(seed) {
  let a = 0x9e3779b9 | 0;
  let b = 0x243f6a88 | 0;
  let c = 0xb7e15162 | 0;
  let d = seed | 0;

  function next() {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  // Box-Muller の対になるもう一方の値をキャッシュしない：
  // キャッシュは PRNG 状態の一部になり、snapshot に入れ忘れると restore 後にずれるため。
  function gauss() {
    const u1 = 1 - next();
    const u2 = next();
    return Math.sqrt(-2 * dm.log(u1)) * dm.cos(6.283185307179586 * u2);
  }

  for (let i = 0; i < 20; i++) next();

  return {
    next,
    gauss,
    getState: () => [a >>> 0, b >>> 0, c >>> 0, d >>> 0],
    setState: (s) => {
      a = s[0] | 0;
      b = s[1] | 0;
      c = s[2] | 0;
      d = s[3] | 0;
    },
  };
}
