import { describe, expect, it } from "vitest";
import {
  createMapper,
  handlePosition,
  isConvex,
  naturalSize,
  orderCorners,
  outline,
  perspectiveAspect,
  subdivide,
  type Corners,
  type Shape,
  type Vec,
} from "../src/core/geometry";
import { findPeriod } from "../src/core/align";
import { coverUv, type Cover, type CoveredMesh } from "../src/core/cover";
import { buildMips, createTex, random, type Rgba, type Tex } from "../src/core/image";
import { flattenLight } from "../src/core/light";
import { pack } from "../src/core/pack";
import { DEFAULT_RELIEF, reliefMaps, resample, turnNormals, type Relief } from "../src/core/relief";
import { DEFAULT_SEAM, renderRip, type Seam } from "../src/core/render";
import { findSurfaces } from "../src/core/surfaces";
import { createWheelSense } from "../src/wheel";

const straight = (corners: Corners): Shape => ({ corners, edges: [[], [], [], []] });

/** Projects a real w by h rectangle through a pinhole camera, tilted by yaw and pitch. */
function photograph(w: number, h: number, yaw: number, pitch: number, f = 1.1, size = 1200): Corners {
  const pts: [number, number][] = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ];
  return pts.map(([x, y]) => {
    const x1 = x * Math.cos(yaw);
    const z1 = x * Math.sin(yaw);
    const y2 = y * Math.cos(pitch) - z1 * Math.sin(pitch);
    const z2 = y * Math.sin(pitch) + z1 * Math.cos(pitch) + 3;
    return { x: size / 2 + (x1 / z2) * f * size, y: size / 2 + (y2 / z2) * f * size };
  }) as Corners;
}

/** A brick-like pattern with noise and a light falloff, as a function of texture position. */
function wall(u: number, v: number): [number, number, number] {
  const row = Math.floor(v * 8);
  const x = u * 5 + (row % 2) * 0.5;
  const mortar = v * 8 - row < 0.12 || x - Math.floor(x) < 0.06;
  const id = Math.sin(row * 91.7 + Math.floor(x) * 47.3) * 43758.5;
  const tint = (id - Math.floor(id)) * 40;
  const grain = 8 * Math.sin(u * 180 + Math.sin(v * 90) * 3);
  const light = 1 - 0.35 * u;
  return mortar
    ? [150 * light, 148 * light, 140 * light]
    : [(120 + tint + grain) * light, (70 + tint * 0.5 + grain) * light, (55 + grain) * light];
}

/** Rough plaster with nothing aligned to the tile, so any border that shows is a seam. */
function plaster(u: number, v: number): [number, number, number] {
  let n = 0;
  for (let i = 1; i <= 9; i++) {
    const a = i * 2.4;
    const f = 5 * 1.45 ** i;
    n += (Math.sin((u * Math.cos(a) + v * Math.sin(a)) * f + i * i) * 26) / Math.sqrt(i);
  }
  const light = 1 - 0.4 * u - 0.15 * v;
  return [(150 + n) * light, (138 + n) * light, (120 + n * 0.8) * light];
}

/** Renders a surface as a photo by solving for texture position at each pixel. */
function shoot(corners: Corners, surface = wall, size = 1200): Rgba {
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  const map = createMapper(straight(corners));
  const o = map(0, 0, { x: 0, y: 0 });
  // Invert the homography from four exact correspondences.
  const [a, b, c, d, e, f, g, h] = (() => {
    const m: number[][] = [];
    const uv = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    corners.forEach((p, i) => {
      const [u, v] = uv[i];
      m.push([p.x, p.y, 1, 0, 0, 0, -u * p.x, -u * p.y, u]);
      m.push([0, 0, 0, p.x, p.y, 1, -v * p.x, -v * p.y, v]);
    });
    for (let i = 0; i < 8; i++) {
      let best = i;
      for (let r = i; r < 8; r++) if (Math.abs(m[r][i]) > Math.abs(m[best][i])) best = r;
      [m[i], m[best]] = [m[best], m[i]];
      for (let r = 0; r < 8; r++) {
        if (r === i) continue;
        const k = m[r][i] / m[i][i];
        for (let q = i; q < 9; q++) m[r][q] -= k * m[i][q];
      }
    }
    return m.map((r, i) => r[8] / r[i]);
  })();
  expect(o.x).toBeCloseTo(corners[0].x, 6);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let s = 0; s < 4; s++) {
        const px = x + 0.25 + (s % 2) * 0.5;
        const py = y + 0.25 + (s >> 1) * 0.5;
        const w = g * px + h * py + 1;
        const rgb = surface((a * px + b * py + c) / w, (d * px + e * py + f) / w);
        for (let k = 0; k < 3; k++) acc[k] += rgb[k] / 4;
      }
      data.set(acc, (y * size + x) * 4);
    }
  }
  return { w: size, h: size, data };
}

/** Jump across the tile border compared with the jumps between ordinary neighbours. */
function borderRatio(t: Tex): { x: number; y: number } {
  const diff = (i: number, j: number) => {
    let s = 0;
    for (let k = 0; k < 3; k++) s += Math.abs(t.data[i * 3 + k] - t.data[j * 3 + k]);
    return s;
  };
  let edgeX = 0;
  let innerX = 0;
  let edgeY = 0;
  let innerY = 0;
  for (let y = 0; y < t.h; y++) {
    edgeX += diff(y * t.w + t.w - 1, y * t.w) / t.h;
    for (let x = 1; x < t.w; x++) innerX += diff(y * t.w + x - 1, y * t.w + x) / (t.h * (t.w - 1));
  }
  for (let x = 0; x < t.w; x++) {
    edgeY += diff((t.h - 1) * t.w + x, x) / t.w;
    for (let y = 1; y < t.h; y++) innerY += diff((y - 1) * t.w + x, y * t.w + x) / (t.w * (t.h - 1));
  }
  return { x: edgeX / innerX, y: edgeY / innerY };
}

describe("geometry", () => {
  it("lands exactly on the corners", () => {
    const c = photograph(2, 1, 0.7, 0.2);
    const map = createMapper(straight(c));
    const uv = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    uv.forEach(([u, v], i) => {
      const p = map(u, v, { x: 0, y: 0 });
      expect(p.x).toBeCloseTo(c[i].x, 6);
      expect(p.y).toBeCloseTo(c[i].y, 6);
    });
  });

  it.each([
    [2, 1, 0.7, 0.25],
    [1, 1, -0.6, 0.3],
    [0.6, 1.4, 0.5, -0.4],
    [1.5, 1, 0.8, 0],
    [1.5, 1, 0, 0],
  ])("recovers the real proportions of a %d x %d wall", (w, h, yaw, pitch) => {
    const c = photograph(w, h, yaw, pitch);
    const size = naturalSize(straight(c), 1200, 1200);
    if (yaw && pitch) expect(perspectiveAspect(c, 1200, 1200)).toBeCloseTo(w / h, 2);
    // With one tilt axis the focal length is unknowable; it must still give something sane.
    expect(size.w / size.h).toBeGreaterThan((w / h) * 0.6);
    expect(size.w / size.h).toBeLessThan((w / h) * 1.4);
  });

  it("orders loose clicks", () => {
    const c = photograph(2, 1, 0.5, 0.2);
    expect(orderCorners([c[2], c[0], c[3], c[1]])).toEqual(c);
  });

  it("keeps the outline when subdividing", () => {
    const shape = straight(photograph(2, 1, 0.7, 0.2));
    shape.edges[0] = [{ t: 0.5, dx: 4, dy: -30 }];
    const more = { ...shape, edges: subdivide(shape) };
    expect(more.edges.map((e) => e.length)).toEqual([3, 1, 1, 1]);
    const before = outline(shape);
    outline(more).forEach((p, i) => {
      expect(Math.hypot(p.x - before[i].x, p.y - before[i].y)).toBeLessThan(2.5);
    });
  });

  it("passes through a bent handle", () => {
    const shape = straight(photograph(2, 1, 0.7, 0.2));
    const handle = { t: 0.5, dx: 4, dy: -30 };
    shape.edges[0] = [handle];
    const p = createMapper(shape)(0.5, 0, { x: 0, y: 0 });
    const q = handlePosition(shape, 0, handle);
    expect(p.x).toBeCloseTo(q.x, 6);
    expect(p.y).toBeCloseTo(q.y, 6);
  });

  it("gives corners that lie on top of each other a usable size", () => {
    const [a, b] = [{ x: 100, y: 100 }, { x: 300, y: 200 }];
    for (const c of [[a, a, a, a], [a, a, b, b], [a, b, b, a]] as Corners[]) {
      const { w, h } = naturalSize(straight(c), 1200, 1200);
      expect(w).toBeGreaterThanOrEqual(8);
      expect(h).toBeGreaterThanOrEqual(8);
    }
  });

  it("makes room for bent edges", () => {
    const box = straight([{ x: 100, y: 300 }, { x: 500, y: 300 }, { x: 500, y: 500 }, { x: 100, y: 500 }]);
    expect(naturalSize(box, 1200, 900)).toEqual({ w: 400, h: 200 });
    const arch = { ...box, edges: [[{ t: 0.5, dx: 0, dy: -200 }], [], [], []] } as Shape;
    const size = naturalSize(arch, 1200, 900);
    expect(size.h).toBeGreaterThan(380);
    expect(size.w).toBeGreaterThan(500);
  });

  it("stays finite for a folded quad", () => {
    const c: [Vec, Vec, Vec, Vec] = [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ];
    expect(isConvex(c)).toBe(false);
    const p = createMapper(straight(c))(0.5, 0.5, { x: 0, y: 0 });
    expect(Number.isFinite(p.x + p.y)).toBe(true);
  });
});

describe("rendering", () => {
  const corners = photograph(1.6, 1.2, 0.75, 0.2);
  const mips = buildMips(shoot(corners));
  const rough = buildMips(shoot(corners, plaster));
  const make = (seam: Partial<Seam>, w = 320, h = 240, photo = rough) =>
    renderRip(photo, straight(corners), w, h, { ...DEFAULT_SEAM, ...seam });

  it("gives back the wall it was photographed from", () => {
    const t = make({}, 320, 240, mips);
    let err = 0;
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const acc = [0, 0, 0];
        for (let s = 0; s < 16; s++) {
          const rgb = wall((x + ((s % 4) + 0.5) / 4) / t.w, (y + ((s >> 2) + 0.5) / 4) / t.h);
          for (let k = 0; k < 3; k++) acc[k] += rgb[k] / 16;
        }
        for (let k = 0; k < 3; k++) err += (t.data[(y * t.w + x) * 3 + k] - acc[k]) ** 2;
      }
    }
    const psnr = 10 * Math.log10(255 ** 2 / (err / (t.w * t.h * 3)));
    expect(psnr).toBeGreaterThan(27);
  });

  it("shows a border before the seams are treated", () => {
    expect(borderRatio(make({})).x).toBeGreaterThan(2.5);
  });

  it.each<[string, Partial<Seam>]>([
    ["stitch", { mode: "stitch" }],
    ["stitch, hard cut", { mode: "stitch", softness: 0 }],
    ["stitch from outside", { mode: "stitch", outside: true }],
    ["stitch, straight", { mode: "stitch", follow: 0, softness: 1 }],
    ["stamp", { mode: "stamp" }],
    ["stamp, rotated and ragged", { mode: "stamp", rotate: 1, noise: 1, density: 0 }],
  ])("%s repeats without a visible border", (_, seam) => {
    const r = borderRatio(make(seam));
    expect(r.x).toBeLessThan(1.6);
    expect(r.y).toBeLessThan(1.6);
  });

  it("only treats the chosen axis", () => {
    const plain = make({});
    const x = make({ mode: "stitch", axis: "x" });
    expect([x.w, x.h]).toEqual([plain.w, plain.h]);
    expect(borderRatio(x).x).toBeLessThan(1.6);
  });

  it("is repeatable for a seed and differs between seeds", () => {
    const a = make({ mode: "stamp", seed: 3 });
    expect(make({ mode: "stamp", seed: 3 }).data).toEqual(a.data);
    expect(make({ mode: "stamp", seed: 4 }).data).not.toEqual(a.data);
  });

  it("handles tiny textures", () => {
    for (const mode of ["off", "stitch", "stamp"] as const) {
      const t = make({ mode, flatten: 1 }, 8, 8);
      expect(t.data.every((v) => Number.isFinite(v))).toBe(true);
    }
  });
});

describe("alignment", () => {
  /** Even courses that climb by `slope` pixels per pixel, as in a slightly crooked cut. */
  const courses = (slope: number) => {
    const t = createTex(220, 160);
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const row = (y - x * slope) / 20;
        const col = x / 40 + (Math.floor(row) % 2) * 0.5;
        const line = row - Math.floor(row) < 0.15 || col - Math.floor(col) < 0.08;
        t.data.fill(line ? 60 : 160, (y * t.w + x) * 3, (y * t.w + x) * 3 + 3);
      }
    }
    return t;
  };

  it("finds the drift of a crooked wall", () => {
    // 160 px is four bricks, over which the courses climb 0.03 * 160 = 5 px.
    const p = findPeriod(courses(0.03), 168, 20, 8);
    expect(p.along).toBeGreaterThan(157);
    expect(p.along).toBeLessThan(163);
    expect(p.across).toBe(5);
  });

  it("leaves a level wall that already fits alone", () => {
    expect(findPeriod(courses(0), 160, 20, 8)).toEqual({ along: 160, across: 0 });
  });
});

describe("light", () => {
  it("evens out a falloff", () => {
    const t = createTex(128, 128);
    for (let i = 0; i < t.data.length; i++) t.data[i] = 60 + ((Math.floor(i / 3) % 128) / 128) * 120;
    const side = (s: Tex, x: number) => s.data[(64 * 128 + x) * 3];
    const flat = flattenLight(t, 1);
    expect(side(t, 118) / side(t, 10)).toBeGreaterThan(2);
    expect(side(flat, 118) / side(flat, 10)).toBeLessThan(1.35);
  });
});

describe("relief", () => {
  const S = 96;
  const relief: Relief = { ...DEFAULT_RELIEF, on: true };
  const around = { x: true, y: true };
  const grey = (shade: (x: number, y: number) => number): Tex => {
    const tex = createTex(S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) tex.data.fill(shade(x, y), (y * S + x) * 3, (y * S + x) * 3 + 3);
    return tex;
  };
  /** A pale disc, off centre so turns and shifts cannot cancel out. */
  const disc = (cx: number, cy: number) => grey((x, y) => (Math.hypot(x - cx, y - cy) < 14 ? 200 : 60));
  const at = (img: Rgba, x: number, y: number) => [...img.data.slice((y * S + x) * 4, (y * S + x) * 4 + 3)];

  it("leaves an even surface flat, matt and open to the light", () => {
    const { normal, orm } = reliefMaps(grey(() => 120), relief, around);
    expect(at(normal, 40, 40)).toEqual([128, 128, 255]);
    expect(at(orm, 40, 40)[0]).toBe(255);
    expect(at(orm, 40, 40)[2]).toBe(0);
  });

  it("points outwards on every side of something that sticks out, with green for up", () => {
    const { normal, height } = reliefMaps(disc(40, 50), relief, around);
    expect(at(height, 40, 50)[0]).toBeGreaterThan(at(height, 80, 10)[0]);
    expect(at(normal, 26, 50)[0]).toBeLessThan(100);
    expect(at(normal, 54, 50)[0]).toBeGreaterThan(155);
    expect(at(normal, 40, 36)[1]).toBeGreaterThan(155);
    expect(at(normal, 40, 64)[1]).toBeLessThan(100);
  });

  it("follows the shapes of a depth model over brightness, and drops the tilt it adds", () => {
    // Even grey, so all the relief has to come from the model: a raised square on a slope.
    const seen = { w: 48, h: 48, data: new Float32Array(48 * 48) };
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) seen.data[y * 48 + x] = x * 0.02 + (x >= 20 && x < 28 && y >= 20 && y < 28 ? 1 : 0);
    }
    const { height, normal } = reliefMaps(grey(() => 120), { ...relief, from: "shapes" }, { x: false, y: false }, seen);
    expect(at(height, 48, 48)[0]).toBeGreaterThan(at(height, 48, 16)[0] + 60);
    expect(at(normal, 39, 48)[0]).toBeLessThan(110);
    expect(at(normal, 56, 48)[0]).toBeGreaterThan(145);
    expect(Math.abs(at(height, 24, 16)[0] - at(height, 72, 16)[0])).toBeLessThan(20);
  });

  it("cuts a box out of a depth picture at another size", () => {
    const seen = { w: 4, h: 2, data: Float32Array.from([0, 1, 2, 3, 10, 11, 12, 13]) };
    expect([...resample(seen, { x: 0, y: 0, w: 4, h: 2 }, 4, 2).data]).toEqual([...seen.data]);
    expect([...resample(seen, { x: 1, y: 0, w: 2, h: 1 }, 2, 1).data]).toEqual([1, 2]);
    expect(resample(seen, { x: 0, y: 0, w: 4, h: 2 }, 1, 1).data[0]).toBeCloseTo(6.5);
  });

  it("swaps in and out when the dark parts stick out", () => {
    const { normal } = reliefMaps(disc(40, 50), { ...relief, dark: true }, around);
    expect(at(normal, 26, 50)[0]).toBeGreaterThan(155);
    expect(at(normal, 40, 36)[1]).toBeLessThan(100);
  });

  it("takes broad light for light, not for a slope", () => {
    const { normal } = reliefMaps(grey((x) => 60 + x), { ...relief, depth: 0.5 }, { x: false, y: false });
    expect(Math.abs(at(normal, 48, 48)[0] - 128)).toBeLessThan(12);
  });

  it("stays seamless: a texture shifted around its border gives the same maps, shifted", () => {
    const still = reliefMaps(disc(48, 48), relief, around);
    const wrapped = grey((x, y) => {
      const d = (v: number) => Math.min(v, S - v);
      return Math.hypot(d(x), d(y)) < 14 ? 200 : 60;
    });
    const over = reliefMaps(wrapped, relief, around);
    for (const [x, y] of [[0, 13], [13, 0], [83, 0], [0, 83], [90, 90]]) {
      const inside = at(still.normal, (x + 48) % S, (y + 48) % S);
      at(over.normal, x, y).forEach((v, i) => expect(Math.abs(v - inside[i])).toBeLessThanOrEqual(1));
    }
  });

  it("turns directions along with the picture on the atlas", () => {
    const straight = disc(40, 50);
    const turned = grey((x, y) => straight.data[((S - 1 - x) * S + y) * 3]);
    const { normal } = reliefMaps(straight, relief, around);
    const picture: Rgba = { w: S, h: S, data: new Uint8ClampedArray(S * S * 4) };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      for (let k = 0; k < 4; k++) picture.data[(y * S + x) * 4 + k] = normal.data[((S - 1 - x) * S + y) * 4 + k];
    }
    turnNormals(picture.data, 1);
    const direct = reliefMaps(turned, relief, around).normal;
    let worst = 0;
    for (let i = 0; i < picture.data.length; i++) worst = Math.max(worst, Math.abs(picture.data[i] - direct.data[i]));
    expect(worst).toBeLessThanOrEqual(1);
  });
});

describe("pack", () => {
  it.each([true, false])("never overlaps (power of two: %s)", (pot) => {
    const rand = random(5);
    for (let round = 0; round < 12; round++) {
      const sizes = Array.from({ length: 1 + Math.floor(rand() * 14) }, () => ({
        w: 8 + Math.floor(rand() * 300),
        h: 8 + Math.floor(rand() * 300),
      }));
      const p = pack(sizes, 4, pot);
      p.boxes.forEach((a, i) => {
        expect(a.w).toBe(sizes[i].w);
        expect(a.x).toBeGreaterThanOrEqual(4);
        expect(a.y).toBeGreaterThanOrEqual(4);
        expect(a.x + a.w).toBeLessThanOrEqual(p.w - 4);
        expect(a.y + a.h).toBeLessThanOrEqual(p.h - 4);
        p.boxes.slice(i + 1).forEach((b) => {
          const clash = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
          expect(clash).toBe(false);
        });
      });
    }
  });
});

describe("covering a model", () => {
  /** A wall 2 wide and 1 tall that faces the viewer, as two triangles. */
  const world = Float32Array.from([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 0, 0, 1, 1, 0, -1, 1, 0]);
  const fromBottom = Float32Array.from([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  const mesh = (uv: Float32Array | null = null, fromTop = false): CoveredMesh => ({
    surfaces: findSurfaces(world),
    world,
    uv,
    fromTop,
  });
  const cover: Cover = { fit: "fill", scale: 1, turn: 0, w: 200, h: 100 };
  /** Texture position at the wall's corners. Height runs from the top, as in the image itself. */
  const corners = (uv: Float32Array) => {
    const at = (i: number) => [uv[i * 2] + 0, uv[i * 2 + 1] + 0];
    return { bottomLeft: at(0), bottomRight: at(1), topRight: at(2), topLeft: at(5) };
  };
  const upright = { topLeft: [0, 0], topRight: [1, 0], bottomRight: [1, 1], bottomLeft: [0, 1] };
  const never = () => false;

  it("finds one flat surface", () => {
    expect(mesh().surfaces.count).toBe(1);
    expect(mesh().surfaces.flat[0]).toBe(1);
  });

  it.each(["fill", "tile"] as const)("puts the top of the image at the top of the wall (%s)", (fit) => {
    expect(corners(coverUv(mesh(), () => ({ ...cover, fit }), never))).toEqual(upright);
  });

  it("does the same through the model's own coordinates, whichever way they run", () => {
    const uv = { ...cover, fit: "uv" as const };
    expect(corners(coverUv(mesh(fromBottom), () => uv, never))).toEqual(upright);
    const flipped = fromBottom.map((v, i) => (i % 2 ? 1 - v : v));
    expect(corners(coverUv(mesh(flipped, true), () => uv, never))).toEqual(upright);
  });

  it("repeats a narrow texture instead of stretching it", () => {
    const c = corners(coverUv(mesh(), () => ({ ...cover, w: 50, h: 100 }), never));
    expect(c.topRight[0] - c.topLeft[0]).toBe(4);
    expect(c.bottomLeft[1] - c.topLeft[1]).toBe(1);
  });

  it("turns by quarters and comes back after four", () => {
    const turned = (turn: number) => corners(coverUv(mesh(), () => ({ ...cover, w: 100, h: 100, fit: "tile", turn }), never));
    expect(turned(1)).not.toEqual(turned(0));
    expect(turned(4)).toEqual(turned(0));
  });

  it("leaves bare surfaces with their own coordinates", () => {
    expect(coverUv(mesh(fromBottom), () => undefined, never)).toEqual(fromBottom);
    expect(corners(coverUv(mesh(fromBottom), () => undefined, () => true))).toEqual(upright);
  });
});

describe("wheel", () => {
  const turn = (deltas: number[], { gap = 16, deltaX = 0, deltaMode = 0 } = {}) => {
    const isWheel = createWheelSense();
    return deltas.map((deltaY, i) => isWheel({ deltaY, deltaX, deltaMode, timeStamp: 1000 + i * gap }));
  };

  it("knows a mouse wheel from a trackpad", () => {
    // Windows and Linux, macOS slow and fast, and Firefox counting lines.
    for (const y of [100, -120, 4.000244140625, -3.9996337890625, -147.9998779296875, 40]) expect(turn([y])).toEqual([true]);
    expect(turn([3], { deltaMode: 1 })).toEqual([true]);
    for (const y of [1, -7, 0]) expect(turn([y])).toEqual([false]);
    expect(turn([4], { deltaX: 2 })).toEqual([false]);
  });

  it("does not change its mind halfway through a movement", () => {
    expect(turn([-2, -40, -130, -8])).toEqual([false, false, false, false]);
    expect(turn([-3.9996337890625, -12, -80])).toEqual([true, true, true]);
    expect(turn([-2, -120], { gap: 500 })).toEqual([false, true]);
  });
});
