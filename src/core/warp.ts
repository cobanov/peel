import type { Mapper } from "./geometry";
import { clamp, createTex, type Rgba, type Tex } from "./image";

const MAX_TAPS = 8;

/** Adds one bilinear sample, scaled by `weight`, to `acc`. Coordinates are clamped to the photo. */
function tap(img: Rgba, x: number, y: number, weight: number, acc: Float64Array): void {
  const fx = clamp(x, 0, img.w - 1);
  const fy = clamp(y, 0, img.h - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(img.w - 1, x0 + 1);
  const y1 = Math.min(img.h - 1, y0 + 1);
  const kx = fx - x0;
  const ky = fy - y0;
  const a = (y0 * img.w + x0) * 4;
  const b = (y0 * img.w + x1) * 4;
  const c = (y1 * img.w + x0) * 4;
  const d = (y1 * img.w + x1) * 4;
  const wa = (1 - kx) * (1 - ky) * weight;
  const wb = kx * (1 - ky) * weight;
  const wc = (1 - kx) * ky * weight;
  const wd = kx * ky * weight;
  const p = img.data;
  acc[0] += p[a] * wa + p[b] * wb + p[c] * wc + p[d] * wd;
  acc[1] += p[a + 1] * wa + p[b + 1] * wb + p[c + 1] * wc + p[d + 1] * wd;
  acc[2] += p[a + 2] * wa + p[b + 2] * wb + p[c + 2] * wc + p[d + 2] * wd;
}

export interface Domain {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export const UNIT: Domain = { u0: 0, v0: 0, u1: 1, v1: 1 };

/**
 * Flattens the mapped region into a w by h texture. A pixel on a steep surface covers a long thin
 * strip of the photo, so each one takes up to eight samples along that strip (anisotropic
 * filtering). This is what keeps grazing-angle walls sharp instead of smeared.
 */
export function warp(mips: Rgba[], map: Mapper, w: number, h: number, domain: Domain = UNIT): Tex {
  const out = createTex(w, h);
  const du = (domain.u1 - domain.u0) / w;
  const dv = (domain.v1 - domain.v0) / h;
  const p = { x: 0, y: 0 };
  const acc = new Float64Array(3);

  let row = new Float64Array((w + 1) * 2);
  let next = new Float64Array((w + 1) * 2);
  const fill = (target: Float64Array, y: number) => {
    const v = domain.v0 + (y + 0.5) * dv;
    for (let x = 0; x <= w; x++) {
      map(domain.u0 + (x + 0.5) * du, v, p);
      target[x * 2] = p.x;
      target[x * 2 + 1] = p.y;
    }
  };

  fill(row, 0);
  for (let y = 0; y < h; y++) {
    fill(next, y + 1);
    for (let x = 0; x < w; x++) {
      const px = row[x * 2];
      const py = row[x * 2 + 1];
      const ax = row[x * 2 + 2] - px;
      const ay = row[x * 2 + 3] - py;
      const bx = next[x * 2] - px;
      const by = next[x * 2 + 1] - py;
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      const along = la >= lb;
      const major = along ? la : lb;
      const minor = along ? lb : la;

      const footprint = Math.max(1, minor, major / MAX_TAPS);
      const lod = Math.min(mips.length - 1, Math.log2(footprint));
      const level = Math.floor(lod);
      const blend = lod - level;
      const taps = clamp(Math.ceil(major / footprint), 1, MAX_TAPS);
      const sx = along ? ax : bx;
      const sy = along ? ay : by;

      acc.fill(0);
      for (let i = 0; i < taps; i++) {
        const k = (i + 0.5) / taps - 0.5;
        const qx = px + sx * k;
        const qy = py + sy * k;
        const s0 = 1 / (1 << level);
        tap(mips[level], qx * s0 - 0.5, qy * s0 - 0.5, (1 - blend) / taps, acc);
        if (blend > 0 && level + 1 < mips.length) {
          const s1 = s0 / 2;
          tap(mips[level + 1], qx * s1 - 0.5, qy * s1 - 0.5, blend / taps, acc);
        } else if (blend > 0) {
          tap(mips[level], qx * s0 - 0.5, qy * s0 - 0.5, blend / taps, acc);
        }
      }
      const o = (y * w + x) * 3;
      out.data[o] = acc[0];
      out.data[o + 1] = acc[1];
      out.data[o + 2] = acc[2];
    }
    [row, next] = [next, row];
  }
  return out;
}
