/** Geometry of a "rip": the four-cornered, optionally curved region cut from a photo. */

export interface Vec {
  x: number;
  y: number;
}

/** A point pulled off a straight edge. `t` runs along the edge, `dx`/`dy` are photo pixels. */
export interface Handle {
  t: number;
  dx: number;
  dy: number;
}

/** Top-left, top-right, bottom-right, bottom-left. */
export type Corners = [Vec, Vec, Vec, Vec];

/** Top (TL to TR), right (TR to BR), bottom (BL to BR), left (TL to BL). */
export type Edges = [Handle[], Handle[], Handle[], Handle[]];

export interface Shape {
  corners: Corners;
  edges: Edges;
}

/** Maps texture space (0..1 across the rip) to photo pixels. Values outside 0..1 extrapolate. */
export type Mapper = (u: number, v: number, out: Vec) => Vec;

const EDGE_ENDS = [
  [0, 1],
  [1, 2],
  [3, 2],
  [0, 3],
] as const;

export function edgeEnds(shape: Shape, edge: number): [Vec, Vec] {
  const [a, b] = EDGE_ENDS[edge];
  return [shape.corners[a], shape.corners[b]];
}

function cross(o: Vec, a: Vec, b: Vec): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

export function isConvex(c: Corners): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const z = cross(c[i], c[(i + 1) % 4], c[(i + 2) % 4]);
    if (Math.abs(z) < 1e-6) return false;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/** Homography taking the unit square to a quad (Heckbert's closed form). */
function squareToQuad([p0, p1, p2, p3]: Corners): number[] {
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dx2 = p3.x - p2.x;
  const dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [
    p1.x - p0.x + g * p1.x,
    p3.x - p0.x + h * p3.x,
    p0.x,
    p1.y - p0.y + g * p1.y,
    p3.y - p0.y + h * p3.y,
    p0.y,
    g,
    h,
  ];
}

/** Perspective map of the four corners only. Falls back to bilinear when the quad is folded. */
function cornerMapper(corners: Corners): Mapper {
  if (isConvex(corners)) {
    const [a, b, c, d, e, f, g, h] = squareToQuad(corners);
    return (u, v, out) => {
      // Extrapolating far past the quad can cross the horizon; hold it just short.
      const w = Math.max(0.08, g * u + h * v + 1);
      out.x = (a * u + b * v + c) / w;
      out.y = (d * u + e * v + f) / w;
      return out;
    };
  }
  const [p0, p1, p2, p3] = corners;
  return (u, v, out) => {
    const a = (1 - u) * (1 - v);
    const b = u * (1 - v);
    const c = u * v;
    const d = (1 - u) * v;
    out.x = a * p0.x + b * p1.x + c * p2.x + d * p3.x;
    out.y = a * p0.y + b * p1.y + c * p2.y + d * p3.y;
    return out;
  };
}

const STEPS = 256;

/** Samples a smooth curve through the handles, pinned to zero at both ends. */
function displacementTable(handles: Handle[]): Float64Array | null {
  if (!handles.some((h) => h.dx !== 0 || h.dy !== 0)) return null;
  const pts = [
    { t: 0, dx: 0, dy: 0 },
    ...[...handles].sort((a, b) => a.t - b.t),
    { t: 1, dx: 0, dy: 0 },
  ];
  const slope = (i: number, key: "dx" | "dy") => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    return (b[key] - a[key]) / Math.max(1e-6, b.t - a.t);
  };
  const table = new Float64Array((STEPS + 1) * 2);
  let seg = 0;
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    while (seg < pts.length - 2 && t > pts[seg + 1].t) seg++;
    const p = pts[seg];
    const q = pts[seg + 1];
    const span = Math.max(1e-6, q.t - p.t);
    const s = Math.min(1, Math.max(0, (t - p.t) / span));
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1;
    const h10 = s3 - 2 * s2 + s;
    const h01 = -2 * s3 + 3 * s2;
    const h11 = s3 - s2;
    table[i * 2] =
      h00 * p.dx + h10 * span * slope(seg, "dx") + h01 * q.dx + h11 * span * slope(seg + 1, "dx");
    table[i * 2 + 1] =
      h00 * p.dy + h10 * span * slope(seg, "dy") + h01 * q.dy + h11 * span * slope(seg + 1, "dy");
  }
  return table;
}

function lookup(table: Float64Array, t: number, axis: 0 | 1): number {
  const f = Math.min(1, Math.max(0, t)) * STEPS;
  const i = Math.min(STEPS - 1, Math.floor(f));
  const k = f - i;
  return table[i * 2 + axis] * (1 - k) + table[(i + 1) * 2 + axis] * k;
}

/**
 * Perspective map plus a Coons blend of the edge curves. With no bent edges this is a plain
 * homography, so straight rips stay exact.
 */
export function createMapper(shape: Shape): Mapper {
  const base = cornerMapper(shape.corners);
  const [top, right, bottom, left] = shape.edges.map(displacementTable);
  if (!top && !right && !bottom && !left) return base;
  return (u, v, out) => {
    base(u, v, out);
    const cu = Math.min(1, Math.max(0, u));
    const cv = Math.min(1, Math.max(0, v));
    for (const axis of [0, 1] as const) {
      let d = 0;
      if (top) d += (1 - cv) * lookup(top, cu, axis);
      if (bottom) d += cv * lookup(bottom, cu, axis);
      if (left) d += (1 - cu) * lookup(left, cv, axis);
      if (right) d += cu * lookup(right, cv, axis);
      if (axis === 0) out.x += d;
      else out.y += d;
    }
    return out;
  };
}

/** Texture-space position of a point on an edge. */
export function edgeUV(edge: number, t: number): [number, number] {
  if (edge === 0) return [t, 0];
  if (edge === 1) return [1, t];
  if (edge === 2) return [t, 1];
  return [0, t];
}

/** Where a handle sits in photo pixels. */
export function handlePosition(shape: Shape, edge: number, handle: Handle): Vec {
  const [u, v] = edgeUV(edge, handle.t);
  const p = cornerMapper(shape.corners)(u, v, { x: 0, y: 0 });
  return { x: p.x + handle.dx, y: p.y + handle.dy };
}

/** Adds a handle halfway between every two neighbours on every edge, keeping the outline as it is. */
export function subdivide(shape: Shape): Edges {
  const map = createMapper(shape);
  const base = cornerMapper(shape.corners);
  return shape.edges.map((handles, edge) => {
    const sorted = [...handles].sort((a, b) => a.t - b.t);
    const ts = [0, ...sorted.map((h) => h.t), 1];
    const added = ts.slice(1).map((t, i) => {
      const mid = (t + ts[i]) / 2;
      const [u, v] = edgeUV(edge, mid);
      const p = map(u, v, { x: 0, y: 0 });
      const q = base(u, v, { x: 0, y: 0 });
      return { t: mid, dx: p.x - q.x, dy: p.y - q.y };
    });
    return [...sorted, ...added].sort((a, b) => a.t - b.t);
  }) as Edges;
}

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

/** Focal length over the photo's long side, for when the quad does not reveal it: about 30mm. */
const TYPICAL_FOCAL = 0.85;

/**
 * Width / height of the real rectangle behind a perspective quad (Zhang and He, "Whiteboard
 * scanning"). Assumes the photo is not cropped, so its centre is the optical centre. A wall
 * tilted along one axis only says nothing about the lens, so that case assumes a typical one.
 */
export function perspectiveAspect(c: Corners, photoW: number, photoH: number): number | null {
  if (!isConvex(c)) return null;
  const s = Math.max(photoW, photoH);
  const m = c.map((p) => [(p.x - photoW / 2) / s, (p.y - photoH / 2) / s, 1]);
  const [m1, m2, m4, m3] = m; // the paper orders them TL, TR, BL, BR
  const x = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const m14 = x(m1, m4);
  const k2 = dot(m14, m3) / dot(x(m2, m4), m3);
  const k3 = dot(m14, m2) / dot(x(m3, m4), m2);
  const n2 = m2.map((q, i) => k2 * q - m1[i]);
  const n3 = m3.map((q, i) => k3 * q - m1[i]);
  if (Math.abs(n2[2]) < 0.02 && Math.abs(n3[2]) < 0.02) {
    return Math.hypot(n2[0], n2[1]) / Math.hypot(n3[0], n3[1]);
  }
  let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  // Outside roughly 12mm to 200mm equivalent, the estimate is noise.
  if (!Number.isFinite(f2) || f2 < 0.33 ** 2 || f2 > 5.6 ** 2) f2 = TYPICAL_FOCAL ** 2;
  const w = Math.sqrt((n2[0] ** 2 + n2[1] ** 2) / f2 + n2[2] ** 2);
  const h = Math.sqrt((n3[0] ** 2 + n3[1] ** 2) / f2 + n3[2] ** 2);
  return w / h;
}

/** How much longer the bent outline makes the texture, across and down. 1 while edges are straight. */
function stretch(shape: Shape): [number, number] {
  if (shape.edges.every((e) => !e.length)) return [1, 1];
  const longest = (map: Mapper, down: boolean) => {
    let most = 0;
    // Both edges and the middle, since an arch can be tallest where no edge shows it.
    for (const side of [0, 0.5, 1]) {
      let length = 0;
      let last: Vec | null = null;
      for (let i = 0; i <= 24; i++) {
        const p = down ? map(side, i / 24, { x: 0, y: 0 }) : map(i / 24, side, { x: 0, y: 0 });
        if (last) length += dist(last, p);
        last = p;
      }
      most = Math.max(most, length);
    }
    return most;
  };
  const bent = createMapper(shape);
  const straight = cornerMapper(shape.corners);
  const ratio = (down: boolean) => longest(bent, down) / Math.max(1, longest(straight, down));
  return [ratio(false), ratio(true)];
}

/** Texture size that keeps the detail of the longest edges, with the real-world proportions. */
export function naturalSize(
  shape: Shape,
  photoW: number,
  photoH: number,
  max = 2048,
): { w: number; h: number } {
  const [tl, tr, br, bl] = shape.corners;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  // Corners on top of each other enclose nothing. Give that a size too, so it can still be drawn.
  if (!(w * h > 0)) return { w: 8, h: 8 };
  const flat = w / Math.max(1, h);
  const [across, down] = stretch(shape);
  const visible = w * h * across * down;
  const aspect = perspectiveAspect(shape.corners, photoW, photoH);
  // Distrust estimates that disagree wildly with what is visible.
  if (aspect && aspect / flat < 4 && flat / aspect < 4) {
    if (aspect > flat) w = h * aspect;
    else h = w / aspect;
  }
  w *= across;
  h *= down;
  // Undoing a grazing angle stretches the far side; more pixels there would only hold blur.
  const k = Math.min(1, max / Math.max(w, h), Math.sqrt((visible * 2) / (w * h)));
  return { w: Math.max(8, Math.round(w * k)), h: Math.max(8, Math.round(h * k)) };
}

/** Orders four loose clicks as TL, TR, BR, BL. */
export function orderCorners(points: Vec[]): Corners {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const ring = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (ring[i].x + ring[i].y < ring[start].x + ring[start].y) start = i;
  }
  return [0, 1, 2, 3].map((i) => ({ ...ring[(start + i) % 4] })) as Corners;
}

/** Outline of the rip in photo pixels, for drawing and hit tests. */
export function outline(shape: Shape, perEdge = 24): Vec[] {
  const map = createMapper(shape);
  const pts: Vec[] = [];
  const walk = (fn: (t: number) => [number, number]) => {
    for (let i = 0; i < perEdge; i++) {
      const [u, v] = fn(i / perEdge);
      pts.push(map(u, v, { x: 0, y: 0 }));
    }
  };
  walk((t) => [t, 0]);
  walk((t) => [1, t]);
  walk((t) => [1 - t, 1]);
  walk((t) => [0, 1 - t]);
  return pts;
}

export function insidePolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
