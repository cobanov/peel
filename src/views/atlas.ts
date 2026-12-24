import { pack, type Box } from "../core/pack";
import { COLORS, placedSize, store, type Rip } from "../doc";
import { layerOf, onRender, surface, type Layer } from "../engine";
import { Viewport, type Drag, type Point } from "../viewport";

export const boxOf = (r: Rip): Box => ({ x: r.place.x, y: r.place.y, ...placedSize(r) });

/** Everything on the atlas plus its padding, rounded up to powers of two when asked. */
export function sheet(): Box {
  const { rips, settings } = store.doc;
  if (!rips.length) return { x: 0, y: 0, w: 0, h: 0 };
  const boxes = rips.map(boxOf);
  const pad = settings.padding;
  const x = Math.min(...boxes.map((b) => b.x)) - pad;
  const y = Math.min(...boxes.map((b) => b.y)) - pad;
  let w = Math.max(...boxes.map((b) => b.x + b.w)) + pad - x;
  let h = Math.max(...boxes.map((b) => b.y + b.h)) + pad - y;
  if (settings.powerOfTwo) {
    w = 2 ** Math.ceil(Math.log2(w));
    h = 2 ** Math.ceil(Math.log2(h));
  }
  return { x, y, w, h };
}

/** Draws a texture into its box, repeated and turned as placed. */
export function drawPlaced(
  ctx: CanvasRenderingContext2D,
  r: Rip,
  x: number,
  y: number,
  k: number,
  layer: Layer = "color",
): void {
  const s = surface(r.id);
  const source = s && layerOf(s, layer);
  if (!source) return;
  const { w, h } = placedSize(r);
  const turned = r.place.rot % 2 === 1;
  const lw = (turned ? h : w) * k;
  const lh = (turned ? w : h) * k;
  const pattern = ctx.createPattern(source, "repeat");
  if (!pattern) return;
  ctx.save();
  ctx.translate(x + (w * k) / 2, y + (h * k) / 2);
  ctx.rotate((r.place.rot * Math.PI) / 2);
  ctx.translate(-lw / 2, -lh / 2);
  pattern.setTransform(
    new DOMMatrix().scale((r.w * k) / source.width, (r.h * k) / source.height),
  );
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, lw, lh);
  ctx.restore();
}

const HANDLES = [
  [0, 0],
  [0.5, 0],
  [1, 0],
  [1, 0.5],
  [1, 1],
  [0.5, 1],
  [0, 1],
  [0, 0.5],
] as const;
const CURSORS = ["nwse", "ns", "nesw", "ew", "nwse", "ns", "nesw", "ew"];

/** The atlas pane: arrange, resize, repeat and pack the ripped textures. */
export class AtlasView {
  readonly view: Viewport;
  private marquee: { a: Point; b: Point } | null = null;
  private framed = "";

  constructor(host: HTMLElement) {
    this.view = new Viewport(host, {
      draw: (ctx) => this.draw(ctx),
      down: (p) => this.down(p),
      pick: (p) => this.at(p)?.id,
      hover: (p) => this.hover(p),
    });
    this.view.onResize = () => {
      if (!this.view.moved) this.fit();
    };
    store.on(() => {
      // Keep the whole sheet in view as it grows, unless someone has zoomed in on something.
      const now = JSON.stringify(sheet());
      if (now !== this.framed && !store.live) {
        this.framed = now;
        if (!this.view.moved) this.fit();
      }
      this.view.redraw();
    });
    onRender(() => this.view.redraw());
  }

  fit(): void {
    const s = sheet();
    if (s.w) this.view.fit(s.x, s.y, s.w, s.h, 20);
  }

  pack(): void {
    const { rips, settings } = store.doc;
    if (!rips.length) return;
    const packed = pack(rips.map(placedSize), settings.padding, settings.powerOfTwo);
    rips.forEach((r, i) => Object.assign(r.place, { x: packed.boxes[i].x, y: packed.boxes[i].y }));
    store.commit();
    this.fit();
  }

  rotate(): void {
    for (const r of store.selected) {
      const before = placedSize(r);
      r.place.rot = (r.place.rot + 1) % 4;
      const after = placedSize(r);
      r.place.x += Math.round((before.w - after.w) / 2);
      r.place.y += Math.round((before.h - after.h) / 2);
    }
    store.commit();
  }

  nudge(dx: number, dy: number): void {
    for (const r of store.selected) {
      r.place.x += dx;
      r.place.y += dy;
    }
    store.commit();
  }

  private handleAt(p: Point): number {
    const r = store.active;
    if (!r || store.selection.length !== 1) return -1;
    const b = boxOf(r);
    const reach = this.view.coarse ? 20 : 8;
    return HANDLES.findIndex(
      ([hx, hy]) =>
        Math.abs(this.view.sx(b.x + b.w * hx) - p.sx) < reach &&
        Math.abs(this.view.sy(b.y + b.h * hy) - p.sy) < reach,
    );
  }

  private at(p: Point): Rip | undefined {
    return [...store.doc.rips].reverse().find((r) => {
      const b = boxOf(r);
      return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
    });
  }

  private hover(p: Point): string {
    const h = this.handleAt(p);
    if (h >= 0) return `${CURSORS[h]}-resize`;
    return this.at(p) ? "move" : "default";
  }

  /** Pulls a line onto the edges of other textures first, then onto the grid. */
  private snap(value: number, lines: number[]): number {
    const { snap, grid } = store.doc.settings;
    if (!snap) return Math.round(value);
    const reach = 7 / this.view.scale;
    let best = Math.round(value);
    let gap = reach;
    for (const l of lines) {
      if (Math.abs(l - value) < gap) {
        gap = Math.abs(l - value);
        best = l;
      }
    }
    if (gap < reach) return best;
    return Math.round(value / grid) * grid;
  }

  private lines(skip: Rip[]): { x: number[]; y: number[] } {
    const others = store.doc.rips.filter((r) => !skip.includes(r)).map(boxOf);
    return {
      x: others.flatMap((b) => [b.x, b.x + b.w]),
      y: others.flatMap((b) => [b.y, b.y + b.h]),
    };
  }

  private down(p: Point): Drag | null {
    const done = { end: () => store.commit(), cancel: () => store.revert() };
    const handle = this.handleAt(p);
    if (handle >= 0 && store.active) return { ...done, move: this.resizer(store.active, handle, p) };

    const hit = this.at(p);
    if (!hit) {
      const keep = p.e.shiftKey || p.e.ctrlKey || p.e.metaKey ? store.selection : [];
      store.select(keep);
      this.marquee = { a: p, b: p };
      return {
        move: (q) => {
          this.marquee = { a: p, b: q };
          const x0 = Math.min(p.x, q.x);
          const x1 = Math.max(p.x, q.x);
          const y0 = Math.min(p.y, q.y);
          const y1 = Math.max(p.y, q.y);
          const inside = store.doc.rips.filter((r) => {
            const b = boxOf(r);
            return b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0;
          });
          store.select([...new Set([...keep, ...inside.map((r) => r.id)])]);
        },
        end: () => {
          this.marquee = null;
        },
        cancel: () => {
          this.marquee = null;
        },
      };
    }
    if (p.e.shiftKey || p.e.ctrlKey || p.e.metaKey) {
      store.toggle(hit.id);
      return null;
    }
    if (!store.selection.includes(hit.id)) store.select([hit.id]);
    const moving = store.selected.map((rip) => ({ rip, x: rip.place.x, y: rip.place.y }));
    const lead = boxOf(hit);
    const lines = this.lines(store.selected);
    return {
      ...done,
      move: (q) => {
        const wantX = lead.x + q.x - p.x;
        const wantY = lead.y + q.y - p.y;
        const pick = (want: number, size: number, ls: number[]) => {
          const near = this.snap(want, ls);
          const far = this.snap(want + size, ls) - size;
          const touches = (v: number) => ls.includes(v) || ls.includes(v + size);
          if (touches(near)) return near;
          return touches(far) ? far : near;
        };
        const dx = pick(wantX, lead.w, lines.x) - lead.x;
        const dy = pick(wantY, lead.h, lines.y) - lead.y;
        for (const m of moving) {
          m.rip.place.x = m.x + dx;
          m.rip.place.y = m.y + dy;
        }
        store.touch();
      },
    };
  }

  /** Plain drag resizes the tile, Ctrl/Cmd/Alt repeats it, Shift keeps proportions. */
  private resizer(rip: Rip, handle: number, start: Point): (q: Point) => void {
    const [hx, hy] = HANDLES[handle];
    const from = boxOf(rip);
    const was = { w: rip.w, h: rip.h, nx: rip.place.nx, ny: rip.place.ny, auto: rip.auto };
    const lines = this.lines([rip]);
    return (q) => {
      const dx = q.x - start.x;
      const dy = q.y - start.y;
      let x0 = from.x;
      let y0 = from.y;
      let x1 = from.x + from.w;
      let y1 = from.y + from.h;
      if (hx === 0) x0 = Math.min(x1 - 4, this.snap(x0 + dx, lines.x));
      if (hx === 1) x1 = Math.max(x0 + 4, this.snap(x1 + dx, lines.x));
      if (hy === 0) y0 = Math.min(y1 - 4, this.snap(y0 + dy, lines.y));
      if (hy === 1) y1 = Math.max(y0 + 4, this.snap(y1 + dy, lines.y));
      const tile = q.e.ctrlKey || q.e.metaKey || q.e.altKey;
      if (q.e.shiftKey && !tile) {
        const k =
          hx === 0.5
            ? (y1 - y0) / from.h
            : hy === 0.5
              ? (x1 - x0) / from.w
              : Math.max((x1 - x0) / from.w, (y1 - y0) / from.h);
        if (hx === 0) x0 = x1 - from.w * k;
        else x1 = x0 + from.w * k;
        if (hy === 0) y0 = y1 - from.h * k;
        else y1 = y0 + from.h * k;
      }
      const turned = rip.place.rot % 2 === 1;
      const w = turned ? y1 - y0 : x1 - x0;
      const h = turned ? x1 - x0 : y1 - y0;
      if (tile) {
        Object.assign(rip, { w: was.w, h: was.h, auto: was.auto });
        rip.place.nx = w / was.w;
        rip.place.ny = h / was.h;
      } else {
        rip.place.nx = was.nx;
        rip.place.ny = was.ny;
        rip.w = Math.min(4096, Math.max(2, Math.round(w / was.nx)));
        rip.h = Math.min(4096, Math.max(2, Math.round(h / was.ny)));
        rip.auto = false;
      }
      rip.place.x = Math.round(x0);
      rip.place.y = Math.round(y0);
      store.touch();
    };
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    const v = this.view;
    const { settings, rips } = store.doc;
    const step = settings.grid * v.scale;
    if (settings.snap && step >= 10) {
      ctx.beginPath();
      for (let x = ((v.ox % step) + step) % step; x < v.width; x += step) {
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, v.height);
      }
      for (let y = ((v.oy % step) + step) % step; y < v.height; y += step) {
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(v.width, Math.round(y) + 0.5);
      }
      ctx.strokeStyle = "rgba(255,255,255,.055)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (rips.length) {
      const s = sheet();
      const [x, y, w, h] = [v.sx(s.x), v.sy(s.y), s.w * v.scale, s.h * v.scale];
      ctx.fillStyle = "rgba(0,0,0,.28)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "rgba(255,255,255,.35)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
    }
    ctx.imageSmoothingEnabled = v.scale < 2;
    ctx.imageSmoothingQuality = "high";
    for (const r of rips) {
      drawPlaced(ctx, r, v.sx(r.place.x), v.sy(r.place.y), v.scale);
      const b = boxOf(r);
      const on = store.selection.includes(r.id);
      ctx.strokeStyle = COLORS[r.color];
      ctx.lineWidth = on ? 2 : 1;
      ctx.strokeRect(v.sx(b.x), v.sy(b.y), b.w * v.scale, b.h * v.scale);
    }
    const r = store.active;
    if (r && store.selection.length === 1) {
      const b = boxOf(r);
      for (const [hx, hy] of HANDLES) {
        ctx.fillStyle = "#fff";
        ctx.strokeStyle = "rgba(0,0,0,.75)";
        ctx.lineWidth = 1.5;
        const x = v.sx(b.x + b.w * hx) - 4;
        const y = v.sy(b.y + b.h * hy) - 4;
        ctx.fillRect(x, y, 8, 8);
        ctx.strokeRect(x, y, 8, 8);
      }
    }
    if (this.marquee) {
      const { a, b } = this.marquee;
      ctx.fillStyle = "rgba(255,255,255,.08)";
      ctx.strokeStyle = "rgba(255,255,255,.7)";
      ctx.lineWidth = 1;
      ctx.fillRect(a.sx, a.sy, b.sx - a.sx, b.sy - a.sy);
      ctx.strokeRect(a.sx, a.sy, b.sx - a.sx, b.sy - a.sy);
    }
  }
}
