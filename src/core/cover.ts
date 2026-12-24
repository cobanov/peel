import { surfaceAxes, type Surfaces } from "./surfaces";

/** How a texture lies on a surface. `w` and `h` are the texture's own size. */
export interface Cover {
  fit: "fill" | "tile" | "uv";
  scale: number;
  /** Quarter turns. */
  turn: number;
  w: number;
  h: number;
}

export interface CoveredMesh {
  surfaces: Surfaces;
  /** Nine numbers per triangle, in world space. */
  world: Float32Array;
  /** The model's own texture coordinates. */
  uv: Float32Array | null;
  /** Whether `uv` measures height from the top, as glTF does, or from the bottom. */
  fromTop: boolean;
}

/** The axis a triangle faces most, for surfaces that curve. */
function facing(world: Float32Array, t: number): [number[], number[]] {
  const p = (i: number, k: number) => world[t * 9 + i * 3 + k];
  const a = [0, 1, 2].map((k) => p(1, k) - p(0, k));
  const b = [0, 1, 2].map((k) => p(2, k) - p(0, k));
  const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const size = n.map(Math.abs);
  const top = size.indexOf(Math.max(...size));
  const dir = [0, 0, 0];
  dir[top] = Math.sign(n[top]) || 1;
  return surfaceAxes(dir[0], dir[1], dir[2]);
}

/**
 * Texture coordinates for every corner of a mesh, height measured from the top so that exported
 * textures stand upright. `coverOf` says what lies on a surface. Bare triangles keep their own
 * coordinates; `flipBare` tells which of those still need turning the glTF way up.
 */
export function coverUv(
  mesh: CoveredMesh,
  coverOf: (surface: number) => Cover | undefined,
  flipBare: (triangle: number) => boolean,
): Float32Array {
  const { surfaces, world } = mesh;
  const tris = surfaces.of.length;
  const out = new Float32Array(tris * 6);
  const axes = Array.from({ length: surfaces.count }, (_, s) =>
    surfaceAxes(surfaces.normals[s * 3], surfaces.normals[s * 3 + 1], surfaces.normals[s * 3 + 2]),
  );
  const covers = axes.map((_, s) => coverOf(s));
  const along = (i: number, d: number[]) =>
    world[i * 3] * d[0] + world[i * 3 + 1] * d[1] + world[i * 3 + 2] * d[2];

  // Left, bottom, right and top of each covered surface, measured along its own axes.
  const bounds = axes.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let i = 0; i < tris * 3; i++) {
    const s = surfaces.of[Math.floor(i / 3)];
    if (!covers[s]) continue;
    const a = along(i, axes[s][0]);
    const b = along(i, axes[s][1]);
    const q = bounds[s];
    q[0] = Math.min(q[0], a);
    q[1] = Math.min(q[1], b);
    q[2] = Math.max(q[2], a);
    q[3] = Math.max(q[3], b);
  }

  for (let t = 0; t < tris; t++) {
    const s = surfaces.of[t];
    const c = covers[s];
    if (!c) {
      if (!mesh.uv) continue;
      const flip = flipBare(t);
      for (let i = t * 3; i < t * 3 + 3; i++) {
        out[i * 2] = mesh.uv[i * 2];
        out[i * 2 + 1] = flip ? 1 - mesh.uv[i * 2 + 1] : mesh.uv[i * 2 + 1];
      }
      continue;
    }
    const [left, bottom, right, top] = bounds[s];
    const [ax, ay] = surfaces.flat[s] ? axes[s] : facing(world, t);
    for (let i = t * 3; i < t * 3 + 3; i++) {
      let u: number;
      let v: number;
      if (c.fit === "uv" && mesh.uv) {
        const raw = mesh.uv[i * 2 + 1];
        u = mesh.uv[i * 2] * c.scale;
        v = (mesh.fromTop ? 1 - raw : raw) * c.scale;
      } else {
        const a = along(i, ax);
        const b = along(i, ay);
        if (c.fit === "fill" && surfaces.flat[s]) {
          // Whole copies only, as many as keep the texture closest to its own proportions.
          const wide = Math.max(1e-6, right - left);
          const tall = Math.max(1e-6, top - bottom);
          const ratio = (wide / tall) * (c.turn % 2 ? c.w / c.h : c.h / c.w);
          u = ((a - left) / wide) * Math.max(1, Math.round(ratio)) * c.scale;
          v = 1 - ((top - b) / tall) * Math.max(1, Math.round(1 / ratio)) * c.scale;
        } else {
          u = (a - left) * c.scale * (c.turn % 2 ? c.w / c.h : c.h / c.w);
          v = 1 - (top - b) * c.scale;
        }
      }
      for (let k = 0; k < c.turn; k++) [u, v] = [v, 1 - u];
      out[i * 2] = u;
      out[i * 2 + 1] = 1 - v;
    }
  }
  return out;
}
