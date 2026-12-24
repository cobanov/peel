import { clamp, random, smoothstep, type Tex } from "./image";

export interface StampOptions {
  /** Patch size as a share of the texture's shorter side. */
  radius: number;
  /** How ragged the patch outlines are. */
  noise: number;
  density: number;
  hardness: number;
  /** How far patches stray from the seam. */
  scatter: number;
  /** Random rotation, 0 to 1 for up to a half turn either way. */
  rotate: number;
  seed: number;
  x: boolean;
  y: boolean;
}

const CANDIDATES = 60;
const PROBES = 72;

/**
 * Hides the tile border under patches copied from elsewhere in the same texture, like a clone
 * stamp. Every write wraps around, so the result repeats. For each patch it tries a number of
 * source spots, takes the one that best matches what is already there and then slides it into
 * register, so mortar lines and grain carry on through the patch.
 */
export function stamp(src: Tex, o: StampOptions): Tex {
  const { w, h } = src;
  const out: Tex = { w, h, data: new Float32Array(src.data) };
  const r = Math.max(2, o.radius * Math.min(w, h));
  const rand = random(o.seed + 7);
  const used: { x: number; y: number }[] = [];

  const probes = Array.from({ length: PROBES }, (_, i) => {
    const a = i * 2.39996;
    const d = Math.sqrt((i + 0.5) / PROBES) * r;
    return { x: Math.cos(a) * d, y: Math.sin(a) * d };
  });
  const wrap = (v: number, n: number) => ((v % n) + n) % n;
  const inset = (n: number) => Math.min(r * 1.5, n * 0.45);

  const place = (cx: number, cy: number, size: number) => {
    const turn = (rand() * 2 - 1) * o.rotate * Math.PI;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const mx = o.x ? inset(w) : 0;
    const my = o.y ? inset(h) : 0;

    const mismatch = (sx: number, sy: number) => {
      let score = 0;
      for (const p of probes) {
        const d =
          (Math.floor(wrap(cy + p.y, h)) * w + Math.floor(wrap(cx + p.x, w))) * 3;
        const ux = clamp(Math.round(sx + p.x * cos - p.y * sin), 0, w - 1);
        const uy = clamp(Math.round(sy + p.x * sin + p.y * cos), 0, h - 1);
        const s = (uy * w + ux) * 3;
        for (let k = 0; k < 3; k++) score += (out.data[d + k] - src.data[s + k]) ** 2;
      }
      // Reusing the same spot is what makes a repeat obvious.
      for (const u of used) {
        const near = Math.hypot(u.x - sx, u.y - sy) / r;
        if (near < 1) score *= 1 + (1 - near) * 0.6;
      }
      return score;
    };
    let best = { x: w / 2, y: h / 2 };
    let bestScore = mismatch(best.x, best.y);
    const consider = (x: number, y: number) => {
      const sx = clamp(x, mx, w - mx);
      const sy = clamp(y, my, h - my);
      const score = mismatch(sx, sy);
      if (score < bestScore) {
        bestScore = score;
        best = { x: sx, y: sy };
      }
    };
    for (let c = 0; c < CANDIDATES; c++) {
      consider(mx + rand() * (w - 2 * mx), my + rand() * (h - 2 * my));
    }
    for (let step = r / 3; step >= 0.75; step /= 2) {
      const { x, y } = best;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) consider(x + i * step, y + j * step);
    }
    used.push(best);

    const lobes = [2, 3, 5, 7].map((f) => ({ f, p: rand() * 6.283, a: rand() / Math.sqrt(f) }));
    const reach = Math.ceil(size * (1 + o.noise * 0.6));
    const inner = clamp(o.hardness, 0, 1) * 0.92;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > reach) continue;
        const a = Math.atan2(dy, dx);
        let edge = 0;
        for (const l of lobes) edge += l.a * Math.sin(a * l.f + l.p);
        const limit = size * (1 + o.noise * 0.45 * edge);
        const alpha = 1 - smoothstep(limit * inner, limit, d);
        if (alpha <= 0) continue;
        const sx = clamp(best.x + dx * cos - dy * sin, 0, w - 1.001);
        const sy = clamp(best.y + dx * sin + dy * cos, 0, h - 1.001);
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const kx = o.rotate > 0 ? sx - x0 : 0;
        const ky = o.rotate > 0 ? sy - y0 : 0;
        const x1 = Math.min(w - 1, x0 + 1);
        const y1 = Math.min(h - 1, y0 + 1);
        const q = (wrap(Math.floor(cy) + dy, h) * w + wrap(Math.floor(cx) + dx, w)) * 3;
        for (let k = 0; k < 3; k++) {
          const v =
            (src.data[(y0 * w + x0) * 3 + k] * (1 - kx) + src.data[(y0 * w + x1) * 3 + k] * kx) *
              (1 - ky) +
            (src.data[(y1 * w + x0) * 3 + k] * (1 - kx) + src.data[(y1 * w + x1) * 3 + k] * kx) *
              ky;
          out.data[q + k] += (v - out.data[q + k]) * alpha;
        }
      }
    }
  };

  const line = (length: number, put: (along: number, across: number, size: number) => void) => {
    // Loose patches first, for a ragged border, then an even run that leaves no gap on the seam.
    const loose = Math.round((length / r) * (0.5 + o.density * 3) * (0.3 + o.scatter));
    for (let i = 0; i < loose; i++) {
      put(rand() * length, (rand() * 2 - 1) * r * 1.6 * o.scatter, r * (0.55 + rand() * 0.5));
    }
    const cover = Math.ceil(length / (r * (0.75 - 0.35 * o.density)));
    for (let i = 0; i < cover; i++) {
      put(((i + rand() * 0.3) / cover) * length, (rand() * 2 - 1) * r * 0.12, r);
    }
  };

  if (o.x) line(h, (along, across, size) => place(across, along, size));
  if (o.y) line(w, (along, across, size) => place(along, across, size));
  return out;
}
