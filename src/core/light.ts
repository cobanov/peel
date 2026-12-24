import { clamp, createTex, smoothLine, transpose, type Tex } from "./image";

/**
 * Evens out broad light and shadow. Measures brightness on a coarse grid, smooths it, and scales
 * each pixel towards the average, so colour and small detail stay as they were.
 */
export function flattenLight(src: Tex, amount: number): Tex {
  if (amount <= 0) return src;
  const gw = Math.max(2, Math.min(48, src.w));
  const gh = Math.max(2, Math.min(48, src.h));
  let grid = createTex(gw, gh);
  const count = new Float32Array(gw * gh);
  let mean = 0;
  for (let y = 0; y < src.h; y++) {
    const gy = Math.min(gh - 1, Math.floor((y / src.h) * gh));
    for (let x = 0; x < src.w; x++) {
      const gx = Math.min(gw - 1, Math.floor((x / src.w) * gw));
      const i = (y * src.w + x) * 3;
      const lum = src.data[i] * 0.299 + src.data[i + 1] * 0.587 + src.data[i + 2] * 0.114;
      grid.data[(gy * gw + gx) * 3] += lum;
      count[gy * gw + gx]++;
      mean += lum;
    }
  }
  mean /= src.w * src.h;
  for (let i = 0; i < count.length; i++) grid.data[i * 3] /= Math.max(1, count[i]);

  const smoothRows = (t: Tex) => {
    for (let y = 0; y < t.h; y++) {
      const line = new Float32Array(t.w);
      for (let x = 0; x < t.w; x++) line[x] = t.data[(y * t.w + x) * 3];
      const s = smoothLine(line, t.w * 0.14, false);
      for (let x = 0; x < t.w; x++) t.data[(y * t.w + x) * 3] = s[x];
    }
    return t;
  };
  grid = transpose(smoothRows(transpose(smoothRows(grid))));

  const out = createTex(src.w, src.h);
  for (let y = 0; y < src.h; y++) {
    const fy = clamp(((y + 0.5) / src.h) * gh - 0.5, 0, gh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ky = fy - y0;
    for (let x = 0; x < src.w; x++) {
      const fx = clamp(((x + 0.5) / src.w) * gw - 0.5, 0, gw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const kx = fx - x0;
      const g = (gx: number, gy: number) => grid.data[(gy * gw + gx) * 3];
      const local =
        (g(x0, y0) * (1 - kx) + g(x1, y0) * kx) * (1 - ky) +
        (g(x0, y1) * (1 - kx) + g(x1, y1) * kx) * ky;
      const gain = clamp((mean / Math.max(4, local)) ** amount, 0.25, 4);
      const i = (y * src.w + x) * 3;
      out.data[i] = src.data[i] * gain;
      out.data[i + 1] = src.data[i + 1] * gain;
      out.data[i + 2] = src.data[i + 2] * gain;
    }
  }
  return out;
}

/**
 * Tilts the image so its left and right sides agree in colour. `gap` is the distance between the
 * two strips being compared and `band` their width. Only the broad difference is removed.
 */
export function matchSides(src: Tex, gap: number, band: number, amount: number, wrap: boolean): Tex {
  if (amount <= 0) return src;
  const out: Tex = { w: src.w, h: src.h, data: new Float32Array(src.data) };
  const strip = Math.max(1, Math.min(band, src.w - gap));
  for (let k = 0; k < 3; k++) {
    const diff = new Float32Array(src.h);
    for (let y = 0; y < src.h; y++) {
      let d = 0;
      for (let x = 0; x < strip; x++) {
        d += src.data[(y * src.w + x + gap) * 3 + k] - src.data[(y * src.w + x) * 3 + k];
      }
      diff[y] = d / strip;
    }
    const smooth = smoothLine(diff, src.h * 0.08, wrap);
    for (let y = 0; y < src.h; y++) {
      for (let x = 0; x < src.w; x++) {
        const ramp = 0.5 - (x + 0.5 - strip / 2) / gap;
        out.data[(y * src.w + x) * 3 + k] += amount * smooth[y] * ramp;
      }
    }
  }
  return out;
}
