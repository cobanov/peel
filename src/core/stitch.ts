import { blur, clamp, createTex, random, smoothstep, type Tex } from "./image";
import { matchSides } from "./light";

export interface StitchOptions {
  /** 0 is a hard cut along the seam, 1 fades across the whole overlap. */
  softness: number;
  /** 0 cuts straight down the middle, 1 lets the cut wander wherever both sides already agree. */
  follow: number;
  /** How much of the broad colour difference between the two sides to remove. */
  match: number;
  seed: number;
}

/**
 * Cheapest top-to-bottom cut. It may run sideways within a row as far as it likes, which is what
 * lets it follow the mortar under a brick instead of slicing through. `path[y]` is the column where
 * the cut leaves row y.
 */
function cheapestPath(cost: Float32Array, w: number, h: number, pin?: number): Int32Array {
  const total = new Float32Array(w * h);
  // Where each cell was reached from: 0 above, 1 from the left, -1 from the right.
  const from = new Int8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const above = y ? total[row - w + x] : pin === undefined || x === pin ? 0 : Infinity;
      total[row + x] = above + cost[row + x];
    }
    for (let x = 1; x < w; x++) {
      const side = total[row + x - 1] + cost[row + x];
      if (side < total[row + x]) {
        total[row + x] = side;
        from[row + x] = 1;
      }
    }
    for (let x = w - 2; x >= 0; x--) {
      const side = total[row + x + 1] + cost[row + x];
      if (side < total[row + x]) {
        total[row + x] = side;
        from[row + x] = -1;
      }
    }
  }
  const last = (h - 1) * w;
  let x = pin ?? 0;
  if (pin === undefined) {
    for (let i = 1; i < w; i++) if (total[last + i] < total[last + x]) x = i;
  }
  const path = new Int32Array(h);
  for (let y = h - 1; y >= 0; y--) {
    path[y] = x;
    while (from[y * w + x]) x -= from[y * w + x];
  }
  return path;
}

/** A cut whose two ends meet, for the pass where the rows already wrap around. */
function closedPath(cost: Float32Array, w: number, h: number): Int32Array {
  const open = cheapestPath(cost, w, h);
  const start = h >> 1;
  const rolled = new Float32Array(w * h);
  rolled.set(cost.subarray(start * w), 0);
  rolled.set(cost.subarray(0, start * w), (h - start) * w);
  const path = cheapestPath(rolled, w, h, open[(start + h - 1) % h]);
  const out = new Int32Array(h);
  for (let y = 0; y < h; y++) out[(y + start) % h] = path[y];
  return out;
}

/** Turns the cut into a blend weight per pixel, 0 for the right side and 1 for the left one. */
function feather(seam: Int32Array, b: number, h: number, radius: number, wrap: boolean): Float32Array {
  const pad = Math.max(1, Math.ceil(radius) * 2);
  const w = b + pad * 2;
  const mask = createTex(w, h + pad * 2);
  for (let y = 0; y < mask.h; y++) {
    const row = y - pad;
    const s = seam[wrap ? ((row % h) + h) % h : clamp(row, 0, h - 1)];
    for (let x = 0; x < w; x++) mask.data[(y * w + x) * 3] = x - pad > s ? 1 : 0;
  }
  const soft = radius >= 0.5 ? blur(mask, radius) : mask;
  const out = new Float32Array(b * h);
  const rim = Math.min(b / 2, Math.max(1.5, radius * 2));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < b; x++) {
      const m = soft.data[((y + pad) * w + x + pad) * 3];
      // Both ends of the overlap must meet their neighbours exactly.
      const enter = smoothstep(-0.5, rim, x);
      const leave = smoothstep(-0.5, rim, b - 1 - x);
      out[y * b + x] = 1 - (1 - m * enter) * leave;
    }
  }
  return out;
}

/**
 * Makes a texture repeat left to right. `src` is `overlap` pixels wider than the result; the extra
 * strip on the right is laid over the left side and the two are joined along the least visible cut.
 * Broad tones are faded over the whole overlap while fine detail switches near the cut, which
 * avoids both a visible line and a double exposure.
 */
export function stitchX(src: Tex, overlap: number, wrapRows: boolean, o: StitchOptions): Tex {
  const w = src.w - overlap;
  const { h } = src;
  const b = overlap;
  if (b < 2) return cropX(src, w);
  const img = matchSides(src, w, b, o.match, wrapRows);

  const cost = new Float32Array(b * h);
  const rand = random(o.seed + 1);
  let mean = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < b; x++) {
      const i = (y * src.w + x) * 3;
      const j = i + w * 3;
      let e = 0;
      for (let k = 0; k < 3; k++) e += (img.data[i + k] - img.data[j + k]) ** 2;
      cost[y * b + x] = e;
      mean += e;
    }
  }
  mean = mean / cost.length + 1;
  const mid = (b - 1) / 2;
  // A few random swells steer the cut somewhere else for each seed.
  const waves = [0, 1, 2].map(() => ({ f: 1 + Math.floor(rand() * 4), p: rand() * 6.283, a: rand() }));
  for (let y = 0; y < h; y++) {
    let sway = 0;
    for (const v of waves) sway += v.a * Math.sin((y / h) * 6.283 * v.f + v.p);
    const center = mid + sway * 0.16 * b * o.follow;
    for (let x = 0; x < b; x++) {
      const off = Math.abs(x - center) / (b / 2);
      const edge = Math.abs(x - mid) / (b / 2);
      cost[y * b + x] =
        0.03 +
        (cost[y * b + x] / mean) * o.follow +
        off * off * (0.1 + 6 * (1 - o.follow)) +
        (edge > 0.85 ? (edge - 0.85) * 40 : 0);
    }
  }
  const seam = wrapRows ? closedPath(cost, b, h) : cheapestPath(cost, b, h);

  const low = blur(img, Math.max(1, b / 10));
  const tones = feather(seam, b, h, b / 8, wrapRows);
  const lines = feather(seam, b, h, (o.softness * o.softness * b) / 3, wrapRows);
  const out = createTex(w, h);
  for (let y = 0; y < h; y++) {
    const row = y * src.w * 3;
    out.data.set(img.data.subarray(row, row + w * 3), y * w * 3);
    for (let x = 0; x < b; x++) {
      const i = row + x * 3;
      const j = i + w * 3;
      const q = (y * w + x) * 3;
      const mt = tones[y * b + x];
      const ml = lines[y * b + x];
      for (let k = 0; k < 3; k++) {
        const tone = low.data[j + k] * (1 - mt) + low.data[i + k] * mt;
        const fine =
          (img.data[j + k] - low.data[j + k]) * (1 - ml) + (img.data[i + k] - low.data[i + k]) * ml;
        out.data[q + k] = tone + fine;
      }
    }
  }
  return out;
}

function cropX(src: Tex, w: number): Tex {
  const out = createTex(w, src.h);
  for (let y = 0; y < src.h; y++) {
    out.data.set(src.data.subarray(y * src.w * 3, (y * src.w + w) * 3), y * w * 3);
  }
  return out;
}
