/** Pixel containers and the small filters everything else is built on. */

/** 8-bit RGBA, as it comes from and goes back to a canvas. */
export interface Rgba {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

/** Float RGB, 0..255, used while processing so repeated passes do not band. */
export interface Tex {
  w: number;
  h: number;
  data: Float32Array;
}

export function createTex(w: number, h: number): Tex {
  return { w, h, data: new Float32Array(w * h * 3) };
}

export function toRgba(tex: Tex): Rgba {
  const data = new Uint8ClampedArray(tex.w * tex.h * 4);
  for (let i = 0, j = 0; j < data.length; i += 3, j += 4) {
    data[j] = tex.data[i];
    data[j + 1] = tex.data[i + 1];
    data[j + 2] = tex.data[i + 2];
    data[j + 3] = 255;
  }
  return { w: tex.w, h: tex.h, data };
}

export function transpose(src: Tex): Tex {
  const out = createTex(src.h, src.w);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const i = (y * src.w + x) * 3;
      const o = (x * src.h + y) * 3;
      out.data[o] = src.data[i];
      out.data[o + 1] = src.data[i + 1];
      out.data[o + 2] = src.data[i + 2];
    }
  }
  return out;
}

/** Halved copies of the photo, so shrinking a big region averages pixels instead of skipping them. */
export function buildMips(img: Rgba): Rgba[] {
  const mips = [img];
  let cur = img;
  while (Math.min(cur.w, cur.h) > 1 && mips.length < 12) {
    const w = Math.max(1, cur.w >> 1);
    const h = Math.max(1, cur.h >> 1);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const r0 = y * 2 * cur.w * 4;
      const r1 = Math.min(cur.h - 1, y * 2 + 1) * cur.w * 4;
      for (let x = 0; x < w; x++) {
        const c0 = x * 8;
        const c1 = Math.min(cur.w - 1, x * 2 + 1) * 4;
        const o = (y * w + x) * 4;
        for (let k = 0; k < 4; k++) {
          data[o + k] =
            (cur.data[r0 + c0 + k] +
              cur.data[r0 + c1 + k] +
              cur.data[r1 + c0 + k] +
              cur.data[r1 + c1 + k] +
              2) >>
            2;
        }
      }
    }
    cur = { w, h, data };
    mips.push(cur);
  }
  return mips;
}

/** Gaussian-weighted running average of a line of values, wrapping or clamping at the ends. */
export function smoothLine(line: Float32Array, sigma: number, wrap: boolean): Float32Array {
  const n = line.length;
  const r = Math.max(1, Math.round(sigma * 2.5));
  const kernel = new Float32Array(r + 1);
  let total = 0;
  for (let i = 0; i <= r; i++) {
    kernel[i] = Math.exp(-0.5 * (i / Math.max(0.01, sigma)) ** 2);
    total += i ? kernel[i] * 2 : kernel[i];
  }
  const at = (i: number) =>
    wrap ? line[((i % n) + n) % n] : line[Math.min(n - 1, Math.max(0, i))];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = at(i) * kernel[0];
    for (let k = 1; k <= r; k++) sum += (at(i - k) + at(i + k)) * kernel[k];
    out[i] = sum / total;
  }
  return out;
}

/** Horizontal box blur, clamped at the borders. */
function boxRows(src: Tex, r: number): Tex {
  const out = createTex(src.w, src.h);
  const n = 2 * r + 1;
  for (let y = 0; y < src.h; y++) {
    const row = y * src.w * 3;
    for (let k = 0; k < 3; k++) {
      const at = (x: number) => src.data[row + Math.min(src.w - 1, Math.max(0, x)) * 3 + k];
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += at(x);
      for (let x = 0; x < src.w; x++) {
        out.data[row + x * 3 + k] = sum / n;
        sum += at(x + r + 1) - at(x - r);
      }
    }
  }
  return out;
}

/** Two box passes each way: close enough to a Gaussian and independent of the radius. */
export function blur(src: Tex, radius: number): Tex {
  const r = Math.max(1, Math.round(radius));
  const rows = boxRows(boxRows(src, r), r);
  return transpose(boxRows(boxRows(transpose(rows), r), r));
}

/** Small deterministic random generator (mulberry32), so a seed always gives the same texture. */
export function random(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
