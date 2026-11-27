const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const ENC = new Uint8Array(64);
const DEC = new Uint8Array(128);
for (let i = 0; i < 64; i++) {
  ENC[i] = ALPHABET.charCodeAt(i);
  DEC[ENC[i]] = i;
}

// btoa / Buffer を使わない：btoa は巨大な配列を一度バイナリ文字列にする必要があり、
// Buffer はブラウザに無い。
export function toBase64(bytes) {
  const n = bytes.length;
  const out = new Uint8Array(Math.ceil(n / 3) * 4);
  let o = 0;
  let i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out[o++] = ENC[v >>> 18];
    out[o++] = ENC[(v >>> 12) & 63];
    out[o++] = ENC[(v >>> 6) & 63];
    out[o++] = ENC[v & 63];
  }
  if (i < n) {
    const two = i + 1 < n;
    const v = (bytes[i] << 16) | (two ? bytes[i + 1] << 8 : 0);
    out[o++] = ENC[v >>> 18];
    out[o++] = ENC[(v >>> 12) & 63];
    out[o++] = two ? ENC[(v >>> 6) & 63] : 61;
    out[o++] = 61;
  }
  let s = '';
  for (let p = 0; p < out.length; p += 8192) {
    s += String.fromCharCode.apply(null, out.subarray(p, Math.min(out.length, p + 8192)));
  }
  return s;
}

export function fromBase64(s) {
  const len = s.length;
  if (len === 0) return new Uint8Array(0);
  let pad = 0;
  if (s.charCodeAt(len - 1) === 61) pad++;
  if (s.charCodeAt(len - 2) === 61) pad++;
  const n = (len / 4) * 3 - pad;
  const out = new Uint8Array(n);
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const v =
      (DEC[s.charCodeAt(i)] << 18) |
      (DEC[s.charCodeAt(i + 1)] << 12) |
      (DEC[s.charCodeAt(i + 2)] << 6) |
      DEC[s.charCodeAt(i + 3)];
    if (o < n) out[o++] = v >>> 16;
    if (o < n) out[o++] = (v >>> 8) & 255;
    if (o < n) out[o++] = v & 255;
  }
  return out;
}

export function createHasher() {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x01000193 | 0;

  function word(w) {
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    h1 ^= Math.imul(k, 0x1b873593);
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) | 0;
    h2 = Math.imul(h2 ^ w, 0x85ebca6b);
    h2 = ((h2 << 11) | (h2 >>> 21)) ^ h1;
  }

  return {
    string(s) {
      word(s.length);
      for (let i = 0; i < s.length; i++) word(s.charCodeAt(i));
    },
    bytes(u8) {
      word(u8.length);
      const n4 = u8.length & ~3;
      for (let i = 0; i < n4; i += 4) {
        word(u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24));
      }
      for (let i = n4; i < u8.length; i++) word(u8[i]);
    },
    digest() {
      const fin = (h) => {
        h ^= h >>> 16;
        h = Math.imul(h, 0x85ebca6b);
        h ^= h >>> 13;
        h = Math.imul(h, 0xc2b2ae35);
        h ^= h >>> 16;
        return (h >>> 0).toString(16).padStart(8, '0');
      };
      return fin(h1) + fin(h2 ^ h1);
    },
  };
}
