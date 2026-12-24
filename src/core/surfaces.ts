/**
 * Splits a triangle mesh into the surfaces a person would point at: a wall, a roof side, the
 * round part of a column. Neighbouring triangles join while the crease between them stays shallow.
 */

export interface Surfaces {
  /** Surface number of each triangle. */
  of: Int32Array;
  count: number;
  /** Area-weighted unit normal per surface, xyz. */
  normals: Float32Array;
  /** Whether every triangle in the surface faces the same way. */
  flat: Uint8Array;
}

/** `pos` holds nine numbers per triangle, in world space. */
export function findSurfaces(pos: ArrayLike<number>, creaseDegrees = 25): Surfaces {
  const tris = Math.floor(pos.length / 9);
  const normals = new Float32Array(tris * 3);
  const areas = new Float32Array(tris);
  let size = 0;
  for (let i = 0; i < pos.length; i++) size = Math.max(size, Math.abs(pos[i]));
  const grid = 1e5 / Math.max(1e-9, size);

  // Triangles in files rarely share vertices, so weld by position.
  const ids = new Map<string, number>();
  const vertex = new Int32Array(tris * 3);
  for (let i = 0; i < tris * 3; i++) {
    const key = `${Math.round(pos[i * 3] * grid)},${Math.round(pos[i * 3 + 1] * grid)},${Math.round(pos[i * 3 + 2] * grid)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    vertex[i] = id;
  }

  for (let t = 0; t < tris; t++) {
    const p = t * 9;
    const ax = pos[p + 3] - pos[p];
    const ay = pos[p + 4] - pos[p + 1];
    const az = pos[p + 5] - pos[p + 2];
    const bx = pos[p + 6] - pos[p];
    const by = pos[p + 7] - pos[p + 1];
    const bz = pos[p + 8] - pos[p + 2];
    const x = ay * bz - az * by;
    const y = az * bx - ax * bz;
    const z = ax * by - ay * bx;
    const l = Math.hypot(x, y, z);
    areas[t] = l / 2;
    if (l > 0) normals.set([x / l, y / l, z / l], t * 3);
  }

  const edges = new Map<number, number[]>();
  const n = ids.size;
  for (let t = 0; t < tris; t++) {
    for (let e = 0; e < 3; e++) {
      const a = vertex[t * 3 + e];
      const b = vertex[t * 3 + ((e + 1) % 3)];
      const key = Math.min(a, b) * n + Math.max(a, b);
      const list = edges.get(key);
      if (list) list.push(t);
      else edges.set(key, [t]);
    }
  }

  const limit = Math.cos((creaseDegrees * Math.PI) / 180);
  const dot = (a: number, b: number) =>
    normals[a * 3] * normals[b * 3] +
    normals[a * 3 + 1] * normals[b * 3 + 1] +
    normals[a * 3 + 2] * normals[b * 3 + 2];
  const of = new Int32Array(tris).fill(-1);
  const out: number[] = [];
  const flat: number[] = [];
  let count = 0;
  for (let seed = 0; seed < tris; seed++) {
    if (of[seed] >= 0) continue;
    const stack = [seed];
    of[seed] = count;
    const sum = [0, 0, 0];
    let even = 1;
    while (stack.length) {
      const t = stack.pop() as number;
      for (let k = 0; k < 3; k++) sum[k] += normals[t * 3 + k] * areas[t];
      if (areas[t] > 0 && areas[seed] > 0 && dot(t, seed) < 0.9995) even = 0;
      for (let e = 0; e < 3; e++) {
        const a = vertex[t * 3 + e];
        const b = vertex[t * 3 + ((e + 1) % 3)];
        for (const other of edges.get(Math.min(a, b) * n + Math.max(a, b)) ?? []) {
          // Slivers have no direction of their own; let them join whatever they touch.
          if (of[other] < 0 && (dot(t, other) >= limit || areas[other] === 0 || areas[t] === 0)) {
            of[other] = count;
            stack.push(other);
          }
        }
      }
    }
    const l = Math.hypot(sum[0], sum[1], sum[2]) || 1;
    out.push(sum[0] / l, sum[1] / l, sum[2] / l);
    flat.push(even);
    count++;
  }
  return { of, count, normals: Float32Array.from(out), flat: Uint8Array.from(flat) };
}

/** Right and up directions on a surface, so textures stand upright on walls. */
export function surfaceAxes(nx: number, ny: number, nz: number): [number[], number[]] {
  if (Math.abs(ny) > 0.95) return [[1, 0, 0], [0, 0, ny > 0 ? -1 : 1]];
  // Up is the world's up, flattened onto the surface.
  const d = ny;
  const up = [-nx * d, 1 - ny * d, -nz * d];
  const l = Math.hypot(up[0], up[1], up[2]);
  const v = up.map((c) => c / l);
  const u = [v[1] * nz - v[2] * ny, v[2] * nx - v[0] * nz, v[0] * ny - v[1] * nx];
  return [u, v];
}
