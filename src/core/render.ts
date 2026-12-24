import { findPeriod } from "./align";
import { createMapper, type Mapper, type Shape } from "./geometry";
import { createTex, transpose, type Rgba, type Tex } from "./image";
import { flattenLight, matchSides } from "./light";
import { stamp } from "./stamp";
import { stitchX } from "./stitch";
import { warp } from "./warp";

export type SeamMode = "off" | "stitch" | "stamp";
export type Axis = "xy" | "x" | "y";

export interface Seam {
  mode: SeamMode;
  axis: Axis;
  seed: number;
  match: number;
  flatten: number;
  // Stitch
  width: number;
  softness: number;
  follow: number;
  /** Shift and level the cut so rows and columns line up across the border. */
  align: boolean;
  /** Take the overlap from the photo around the rip, so the repeat stays exactly one rip wide. */
  outside: boolean;
  // Stamp
  radius: number;
  noise: number;
  density: number;
  hardness: number;
  scatter: number;
  rotate: number;
}

export const DEFAULT_SEAM: Seam = {
  mode: "off",
  axis: "xy",
  seed: 1,
  match: 1,
  flatten: 0,
  width: 0.35,
  softness: 0.25,
  follow: 1,
  align: true,
  outside: false,
  radius: 0.16,
  noise: 0.5,
  density: 0.5,
  hardness: 0.6,
  scatter: 0.4,
  rotate: 0,
};

function roll(src: Tex, dx: number, dy: number): Tex {
  if (!dx && !dy) return src;
  const out = createTex(src.w, src.h);
  for (let y = 0; y < src.h; y++) {
    const ty = (y + dy + src.h) % src.h;
    for (let x = 0; x < src.w; x++) {
      const i = (y * src.w + x) * 3;
      const o = (ty * src.w + ((x + dx + src.w) % src.w)) * 3;
      out.data[o] = src.data[i];
      out.data[o + 1] = src.data[i + 1];
      out.data[o + 2] = src.data[i + 2];
    }
  }
  return out;
}

const PROBE = 200;

/** Overlap as a share of one repeat. */
const overlapShare = (seam: Seam) => 0.04 + seam.width * 0.44;

/**
 * Texture coordinates for a stitched render: which way one repeat runs across the photo, across
 * and down, and how much overlap that leaves. Straight unless alignment finds a better fit.
 */
function layOut(mips: Rgba[], map: Mapper, w: number, h: number, seam: Seam, doX: boolean, doY: boolean) {
  const share = overlapShare(seam);
  // Inside the outline the overlap eats into the texture; outside it, one repeat is the outline.
  const span = (on: boolean) => (on ? (seam.outside ? 1 + share : 1) : 1);
  const spanX = span(doX);
  const spanY = span(doY);
  const u0 = (1 - spanX) / 2;
  const v0 = (1 - spanY) / 2;
  const stepX = { u: doX ? spanX / (1 + share) : 1, v: 0 };
  const stepY = { u: 0, v: doY ? spanY / (1 + share) : 1 };

  if (seam.align) {
    const k = Math.min(1, PROBE / Math.max(w, h));
    const pw = Math.max(16, Math.round(w * k));
    const ph = Math.max(16, Math.round(h * k));
    const probe = warp(mips, map, pw, ph, { u0, v0, u1: u0 + spanX, v1: v0 + spanY });
    if (doX) {
      const size = Math.round((pw * stepX.u) / spanX);
      const p = findPeriod(probe, size, Math.round(pw * 0.1), Math.round(ph * 0.05));
      stepX.u = (p.along / pw) * spanX;
      stepX.v = (p.across / ph) * spanY;
    }
    if (doY) {
      const size = Math.round((ph * stepY.v) / spanY);
      const p = findPeriod(transpose(probe), size, Math.round(ph * 0.1), Math.round(pw * 0.05));
      stepY.v = (p.along / ph) * spanY;
      stepY.u = (p.across / pw) * spanX;
    }
  }
  const bx = doX ? Math.max(2, Math.round((spanX / stepX.u - 1) * w)) : 0;
  const by = doY ? Math.max(2, Math.round((spanY / stepY.v - 1) * h)) : 0;
  // Spread the correction around the middle instead of letting one corner take all of it.
  const cu = u0 - stepY.u / 2;
  const cv = v0 - stepX.v / 2;
  const laid: Mapper = (s, t, out) =>
    map(cu + s * stepX.u + t * stepY.u, cv + s * stepX.v + t * stepY.v, out);
  return { laid, bx, by };
}

/** The whole pipeline: flatten the perspective, even the light, hide the seams. */
export function renderRip(mips: Rgba[], shape: Shape, w: number, h: number, seam: Seam): Tex {
  const map = createMapper(shape);
  const doX = seam.axis !== "y";
  const doY = seam.axis !== "x";

  if (seam.mode === "stitch") {
    const { laid, bx, by } = layOut(mips, map, w, h, seam, doX, doY);
    let tex = warp(mips, laid, w + bx, h + by, { u0: 0, v0: 0, u1: 1 + bx / w, v1: 1 + by / h });
    tex = flattenLight(tex, seam.flatten);
    if (doX) tex = stitchX(tex, bx, false, seam);
    if (doY) tex = transpose(stitchX(transpose(tex), by, doX, { ...seam, seed: seam.seed + 101 }));
    return seam.outside ? roll(tex, -Math.round(bx / 2), -Math.round(by / 2)) : tex;
  }

  let tex = flattenLight(warp(mips, map, w, h), seam.flatten);
  if (seam.mode === "stamp") {
    const strip = (n: number) => Math.max(1, Math.round(n * 0.04));
    if (doX) tex = matchSides(tex, w - strip(w), strip(w), seam.match, false);
    if (doY) {
      tex = transpose(matchSides(transpose(tex), h - strip(h), strip(h), seam.match, doX));
    }
    tex = stamp(tex, { ...seam, x: doX, y: doY });
  }
  return tex;
}
