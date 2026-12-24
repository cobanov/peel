export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const contains = (a: Box, b: Box) =>
  b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;

/** MaxRects, best short side fit. Returns null when something does not fit. */
function tryPack(sizes: { w: number; h: number }[], w: number, h: number): Box[] | null {
  let free: Box[] = [{ x: 0, y: 0, w, h }];
  const order = sizes
    .map((s, i) => ({ ...s, i }))
    .sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);
  const placed: Box[] = new Array(sizes.length);
  for (const item of order) {
    let best: Box | null = null;
    let score = Infinity;
    for (const f of free) {
      if (item.w > f.w || item.h > f.h) continue;
      const s = Math.min(f.w - item.w, f.h - item.h) + (f.x + f.y) * 1e-4;
      if (s < score) {
        score = s;
        best = { x: f.x, y: f.y, w: item.w, h: item.h };
      }
    }
    if (!best) return null;
    const spot = best;
    placed[item.i] = spot;
    const split: Box[] = [];
    for (const f of free) {
      if (!overlaps(f, spot)) {
        split.push(f);
        continue;
      }
      if (spot.x > f.x) split.push({ ...f, w: spot.x - f.x });
      if (spot.x + spot.w < f.x + f.w) {
        split.push({ ...f, x: spot.x + spot.w, w: f.x + f.w - spot.x - spot.w });
      }
      if (spot.y > f.y) split.push({ ...f, h: spot.y - f.y });
      if (spot.y + spot.h < f.y + f.h) {
        split.push({ ...f, y: spot.y + spot.h, h: f.y + f.h - spot.y - spot.h });
      }
    }
    free = split.filter(
      (a, i) => !split.some((b, j) => i !== j && contains(b, a) && (j < i || !contains(a, b))),
    );
  }
  return placed;
}

export interface Packed {
  w: number;
  h: number;
  boxes: Box[];
}

/** Smallest sheet that holds every texture, with `padding` pixels around each. */
export function pack(
  sizes: { w: number; h: number }[],
  padding: number,
  powerOfTwo: boolean,
): Packed {
  if (!sizes.length) return { w: 0, h: 0, boxes: [] };
  const padded = sizes.map((s) => ({ w: Math.ceil(s.w) + padding * 2, h: Math.ceil(s.h) + padding * 2 }));
  const area = padded.reduce((s, p) => s + p.w * p.h, 0);
  const minW = Math.max(...padded.map((p) => p.w));
  const minH = Math.max(...padded.map((p) => p.h));

  const options: [number, number][] = [];
  if (powerOfTwo) {
    for (let i = 3; i <= 15; i++) {
      for (let j = 3; j <= 15; j++) {
        const w = 2 ** i;
        const h = 2 ** j;
        if (w >= minW && h >= minH && w * h >= area && w <= h * 4 && h <= w * 4) options.push([w, h]);
      }
    }
  }
  if (!options.length) {
    const side = Math.sqrt(area);
    for (let k = 0; k < 48; k++) {
      const w = Math.max(minW, Math.ceil(side * (0.7 + k * 0.04)));
      options.push([w, Math.max(minH, Math.ceil(side * 8))]);
    }
  }

  let best: Packed | null = null;
  const cost = (p: { w: number; h: number }) =>
    p.w * p.h * (1 + 0.15 * Math.abs(Math.log2(p.w / p.h)));
  for (const [w, h] of options.sort((a, b) => a[0] * a[1] - b[0] * b[1])) {
    const boxes = tryPack(padded, w, h);
    if (!boxes) continue;
    const used = powerOfTwo
      ? { w, h }
      : { w: Math.max(...boxes.map((b) => b.x + b.w)), h: Math.max(...boxes.map((b) => b.y + b.h)) };
    if (!best || cost(used) < cost(best)) best = { ...used, boxes };
  }
  if (!best) {
    // Very long strips can miss every candidate; a single column always works.
    let y = 0;
    const boxes = padded.map((p) => {
      const box = { x: 0, y, w: p.w, h: p.h };
      y += p.h;
      return box;
    });
    best = { w: minW, h: y, boxes };
  }
  return {
    w: best.w,
    h: best.h,
    boxes: best.boxes.map((b, i) => ({
      x: b.x + padding,
      y: b.y + padding,
      w: sizes[i].w,
      h: sizes[i].h,
    })),
  };
}
