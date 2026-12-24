import {
  createMapper,
  edgeEnds,
  edgeUV,
  handlePosition,
  insidePolygon,
  orderCorners,
  outline,
  subdivide,
  type Corners,
  type Vec,
} from "../core/geometry";
import { COLORS, store, type Rip } from "../doc";
import { bitmaps } from "../files";
import { tools } from "../tools";
import { Viewport, type Drag, type Point } from "../viewport";

type Grip =
  | { kind: "corner"; rip: Rip; index: number }
  | { kind: "handle"; rip: Rip; edge: number; index: number }
  | { kind: "edge"; rip: Rip; edge: number; t: number }
  | { kind: "body"; rip: Rip };

/** The photo pane: draw a rip, then drag its corners onto the surface you want. */
export class PhotoView {
  readonly view: Viewport;
  /** Corners clicked so far with the corner tool, or null when another tool is active. */
  draft: Vec[] | null = null;
  onDraft?: () => void;
  private loupe: { at: Vec; sx: number; sy: number } | null = null;
  private band: { a: Vec; b: Vec } | null = null;
  private pointer: Vec | null = null;
  private seen = 0;

  constructor(host: HTMLElement) {
    this.view = new Viewport(host, {
      draw: (ctx) => this.draw(ctx),
      down: (p) => this.down(p),
      hover: (p) => this.hover(p),
      double: (p) => this.double(p),
      pick: (p) => this.grip(p)?.rip.id,
    });
    this.view.onResize = () => {
      if (!this.view.moved) this.fit();
    };
    store.on(() => {
      if (store.doc.photos.length !== this.seen) this.fit();
      this.view.redraw();
    });
    tools.on(() => this.restart());
  }

  fit(): void {
    const { photos } = store.doc;
    if (!photos.length || !this.view.width) {
      this.seen = 0;
      return;
    }
    this.seen = photos.length;
    const last = photos[photos.length - 1];
    const w = store.photoX(last.id) + last.w;
    this.view.fit(0, 0, w, Math.max(...photos.map((p) => p.h)), 24);
  }

  /** Drops half-placed corners and gets ready for the current tool. */
  restart(): void {
    this.draft = tools.current === "corners" ? [] : null;
    this.loupe = null;
    this.onDraft?.();
    this.view.redraw();
  }

  /** Adds a bendable point between every two on the selected rips. */
  subdivide(): void {
    for (const r of store.selected) if (r.shape.edges[0].length < 15) r.shape.edges = subdivide(r.shape);
    store.commit();
  }

  straighten(): void {
    for (const r of store.selected) {
      r.shape.edges = [[], [], [], []];
      store.fitSize(r);
    }
    store.commit();
  }

  nudge(dx: number, dy: number): void {
    for (const r of store.selected) {
      for (const c of r.shape.corners) {
        c.x += dx;
        c.y += dy;
      }
    }
    store.commit();
  }

  private photoAt(p: Vec) {
    return store.doc.photos.find((ph) => {
      const x = store.photoX(ph.id);
      return p.x >= x && p.x <= x + ph.w && p.y >= 0 && p.y <= ph.h;
    });
  }

  private bodyAt(p: Vec): Rip | undefined {
    return [...store.selected, ...[...store.doc.rips].reverse()].find((rip) =>
      insidePolygon({ x: p.x - store.photoX(rip.photo), y: p.y }, outline(rip.shape, 12)),
    );
  }

  /** What is under the pointer. Edges only count for the tools that bend them. */
  private grip(p: Point, edges = tools.current === "bend"): Grip | null {
    const reach = (this.view.coarse ? 22 : 10) / this.view.scale;
    const near = (x: number, y: number, q: Vec) => Math.hypot(q.x - x, q.y - y) < reach;
    for (const rip of store.selected) {
      const x = p.x - store.photoX(rip.photo);
      const corner = rip.shape.corners.findIndex((c) => near(x, p.y, c));
      if (corner >= 0) return { kind: "corner", rip, index: corner };
      for (let edge = 0; edge < 4; edge++) {
        const index = rip.shape.edges[edge].findIndex((h) =>
          near(x, p.y, handlePosition(rip.shape, edge, h)),
        );
        if (index >= 0) return { kind: "handle", rip, edge, index };
      }
    }
    for (const rip of edges ? store.selected : []) {
      const x = p.x - store.photoX(rip.photo);
      const map = createMapper(rip.shape);
      for (let edge = 0; edge < 4; edge++) {
        let best = Infinity;
        let at = 0;
        for (let i = 1; i < 64; i++) {
          const [u, v] = edgeUV(edge, i / 64);
          const q = map(u, v, { x: 0, y: 0 });
          const d = Math.hypot(q.x - x, q.y - p.y);
          if (d < best) {
            best = d;
            at = i / 64;
          }
        }
        const [a, b] = edgeEnds(rip.shape, edge);
        const step = Math.hypot(a.x - b.x, a.y - b.y) / 64;
        if (best < reach * 0.6 + step) return { kind: "edge", rip, edge, t: at };
      }
    }
    const rip = this.bodyAt(p);
    return rip ? { kind: "body", rip } : null;
  }

  private hover(p: Point): string {
    this.pointer = p;
    const g = this.grip(p);
    const onPoint = g?.kind === "corner" || g?.kind === "handle";
    if (this.draft) {
      this.loupe = this.photoAt(p) && !(onPoint && !this.draft.length) ? { at: p, sx: p.sx, sy: p.sy } : null;
      this.view.redraw();
      return onPoint && !this.draft.length ? "pointer" : "crosshair";
    }
    if (onPoint) return "pointer";
    if (g?.kind === "edge") return "copy";
    const cutting = tools.current === "cut";
    if (g && (!cutting || store.selection.includes(g.rip.id))) return "move";
    return cutting && this.photoAt(p) ? "crosshair" : "default";
  }

  private double(p: Point): void {
    if (this.draft || tools.current === "bend") return;
    const g = this.grip(p, true);
    if (g?.kind === "edge") {
      this.addHandle(g.rip, g.edge, g.t);
      store.commit();
    } else if (g?.kind === "handle") {
      g.rip.shape.edges[g.edge].splice(g.index, 1);
      store.fitSize(g.rip);
      store.commit();
    }
  }

  private addHandle(rip: Rip, edge: number, t: number): number {
    const [u, v] = edgeUV(edge, t);
    const on = createMapper(rip.shape)(u, v, { x: 0, y: 0 });
    const flat = handlePosition(rip.shape, edge, { t, dx: 0, dy: 0 });
    return rip.shape.edges[edge].push({ t, dx: on.x - flat.x, dy: on.y - flat.y }) - 1;
  }

  private down(p: Point): Drag | null {
    let g = this.grip(p);
    const onPoint = g?.kind === "corner" || g?.kind === "handle";
    if (this.draft && (this.draft.length || !onPoint)) return this.placeCorner(p);
    const added = g?.kind === "edge";
    if (g?.kind === "edge") g = { ...g, kind: "handle", index: this.addHandle(g.rip, g.edge, g.t) };
    const start = { x: p.x, y: p.y };
    const finish = {
      end: () => {
        this.loupe = null;
        store.commit();
      },
      cancel: () => {
        this.loupe = null;
        store.revert();
      },
    };

    const cutting = tools.current === "cut";
    if (cutting && (!g || (g.kind === "body" && !store.selection.includes(g.rip.id)))) return this.sketch(p);
    if (!g) {
      store.select([]);
      return this.view.pan(p);
    }
    const { rip } = g;
    const px = store.photoX(rip.photo);

    if (g.kind === "body") {
      if (p.e.shiftKey) {
        store.toggle(rip.id);
        return null;
      }
      if (!store.selection.includes(rip.id)) store.select([rip.id]);
    }
    const before = store.selected.map((r) => ({ rip: r, shape: structuredClone(r.shape) }));

    if (g.kind === "body" || p.e.ctrlKey || p.e.metaKey) {
      const own = before.find((b) => b.rip === rip) ?? before[0];
      const cx = own.shape.corners.reduce((s, c) => s + c.x, 0) / 4 + px;
      const cy = own.shape.corners.reduce((s, c) => s + c.y, 0) / 4;
      const from = Math.hypot(start.x - cx, start.y - cy);
      return {
        ...finish,
        move: (q) => {
          const grow = q.e.ctrlKey || q.e.metaKey;
          const k = grow ? Math.max(0.05, Math.hypot(q.x - cx, q.y - cy) / Math.max(1, from)) : 1;
          for (const b of before) {
            const mx = b.shape.corners.reduce((s, c) => s + c.x, 0) / 4;
            const my = b.shape.corners.reduce((s, c) => s + c.y, 0) / 4;
            const dx = grow ? 0 : q.x - start.x;
            const dy = grow ? 0 : q.y - start.y;
            b.rip.shape.corners = b.shape.corners.map((c) => ({
              x: mx + (c.x - mx) * k + dx,
              y: my + (c.y - my) * k + dy,
            })) as Corners;
            b.rip.shape.edges = b.shape.edges.map((e) =>
              e.map((h) => ({ t: h.t, dx: h.dx * k, dy: h.dy * k })),
            ) as Rip["shape"]["edges"];
            store.fitSize(b.rip);
          }
          store.touch();
        },
      };
    }

    if (g.kind === "corner") {
      const origin = { ...rip.shape.corners[g.index] };
      return {
        ...finish,
        move: (q) => {
          let dx = q.x - start.x;
          let dy = q.y - start.y;
          if (q.e.shiftKey) {
            if (Math.abs(dx) > Math.abs(dy)) dy = 0;
            else dx = 0;
          }
          const c = { x: origin.x + dx, y: origin.y + dy };
          rip.shape.corners[g.index] = c;
          store.fitSize(rip);
          this.loupe = { at: { x: c.x + px, y: c.y }, sx: q.sx, sy: q.sy };
          store.touch();
        },
      };
    }

    const { edge, index } = g;
    const handle = rip.shape.edges[edge][index];
    const origin = { ...handle };
    let moved = added;
    return {
      ...finish,
      end: () => {
        // With the bend tool, a plain click on a point takes it away again.
        if (!moved && tools.current === "bend") rip.shape.edges[edge].splice(index, 1);
        store.fitSize(rip);
        finish.end();
      },
      move: (q) => {
        moved ||= Math.hypot(q.sx - p.sx, q.sy - p.sy) > 3;
        handle.dx = origin.dx + q.x - start.x;
        handle.dy = origin.dy + q.y - start.y;
        store.fitSize(rip);
        const at = handlePosition(rip.shape, edge, handle);
        this.loupe = { at: { x: at.x + px, y: at.y }, sx: q.sx, sy: q.sy };
        store.touch();
      },
    };
  }

  /** Dragging on bare photo draws a new rectangle to start from. */
  private sketch(p: Point): Drag | null {
    const photo = this.photoAt(p);
    if (!photo) {
      store.select([]);
      return null;
    }
    const px = store.photoX(photo.id);
    this.band = { a: p, b: p };
    return {
      move: (q) => {
        this.band = { a: p, b: q };
        this.view.redraw();
      },
      cancel: () => {
        this.band = null;
      },
      end: (q) => {
        this.band = null;
        const far = Math.min(Math.abs(q.sx - p.sx), Math.abs(q.sy - p.sy));
        if (far < 8) {
          const under = this.bodyAt(p);
          store.select(under ? [under.id] : []);
          return;
        }
        const x0 = Math.min(p.x, q.x) - px;
        const x1 = Math.max(p.x, q.x) - px;
        const y0 = Math.min(p.y, q.y);
        const y1 = Math.max(p.y, q.y);
        store.addRip(photo.id, {
          corners: [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 },
          ],
          edges: [[], [], [], []],
        });
        store.commit();
      },
    };
  }

  private placeCorner(p: Point): Drag | null {
    const photo = this.photoAt(p);
    if (!photo || !this.draft) return null;
    // The second half of a double click is not another corner.
    if (this.draft.some((d) => Math.hypot(d.x - p.x, d.y - p.y) * this.view.scale < 6)) return null;
    this.draft.push({ x: p.x, y: p.y });
    if (this.draft.length === 4) {
      const px = store.photoX(photo.id);
      const corners = orderCorners(this.draft.map((d) => ({ x: d.x - px, y: d.y })));
      this.draft = [];
      this.loupe = null;
      store.addRip(photo.id, { corners, edges: [[], [], [], []] });
      store.commit();
    }
    this.onDraft?.();
    this.view.redraw();
    return null;
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    const v = this.view;
    for (const photo of store.doc.photos) {
      const bmp = bitmaps.get(photo.id);
      const x = store.photoX(photo.id);
      ctx.imageSmoothingEnabled = v.scale < 3;
      ctx.imageSmoothingQuality = "high";
      if (bmp) ctx.drawImage(bmp, v.sx(x), v.sy(0), photo.w * v.scale, photo.h * v.scale);
    }
    for (const rip of store.doc.rips) if (!store.selection.includes(rip.id)) this.drawRip(ctx, rip);
    for (const rip of store.selected) this.drawRip(ctx, rip);

    if (this.band) {
      const { a, b } = this.band;
      ctx.beginPath();
      ctx.rect(v.sx(a.x), v.sy(a.y), (b.x - a.x) * v.scale, (b.y - a.y) * v.scale);
      this.stroke(ctx, "#fff", 1.5);
    }
    if (this.draft) {
      ctx.beginPath();
      const pts = [...this.draft, ...(this.pointer ? [this.pointer] : [])];
      pts.forEach((p, i) => (i ? ctx.lineTo(v.sx(p.x), v.sy(p.y)) : ctx.moveTo(v.sx(p.x), v.sy(p.y))));
      if (pts.length > 2) ctx.closePath();
      this.stroke(ctx, "#fff", 1.5);
      for (const p of this.draft) this.knob(ctx, v.sx(p.x), v.sy(p.y), "#fff", 5);
    }
    if (this.loupe) this.drawLoupe(ctx);
  }

  /** A line that reads on any photo: colour over a dark casing. */
  private stroke(ctx: CanvasRenderingContext2D, color: string, width: number): void {
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,.55)";
    ctx.lineWidth = width + 2;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  private knob(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, r: number): void {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(0,0,0,.75)";
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  }

  private drawRip(ctx: CanvasRenderingContext2D, rip: Rip): void {
    const v = this.view;
    const px = store.photoX(rip.photo);
    const on = store.selection.includes(rip.id);
    const color = COLORS[rip.color];
    if (on) {
      const map = createMapper(rip.shape);
      ctx.beginPath();
      for (const s of [1 / 3, 2 / 3]) {
        for (let i = 0; i <= 16; i++) {
          const p = map(s, i / 16, { x: 0, y: 0 });
          ctx[i ? "lineTo" : "moveTo"](v.sx(p.x + px), v.sy(p.y));
        }
        for (let i = 0; i <= 16; i++) {
          const p = map(i / 16, s, { x: 0, y: 0 });
          ctx[i ? "lineTo" : "moveTo"](v.sx(p.x + px), v.sy(p.y));
        }
      }
      ctx.strokeStyle = "rgba(255,255,255,.45)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.beginPath();
    for (const p of outline(rip.shape)) ctx.lineTo(v.sx(p.x + px), v.sy(p.y));
    ctx.closePath();
    this.stroke(ctx, color, on ? 2 : 1.25);
    if (!on) return;
    rip.shape.edges.forEach((edge, i) => {
      for (const h of edge) {
        const p = handlePosition(rip.shape, i, h);
        this.knob(ctx, v.sx(p.x + px), v.sy(p.y), color, 4);
      }
    });
    for (const c of rip.shape.corners) this.knob(ctx, v.sx(c.x + px), v.sy(c.y), "#fff", 5.5);
  }

  /** Magnified view of the spot under the pointer, for placing a corner exactly. */
  private drawLoupe(ctx: CanvasRenderingContext2D): void {
    if (!this.loupe) return;
    const v = this.view;
    const { at, sx, sy } = this.loupe;
    const photo = this.photoAt(at);
    const bmp = photo && bitmaps.get(photo.id);
    if (!photo || !bmp) return;
    const r = 62;
    const zoom = Math.max(3, v.scale * 4);
    const x = sx + (sx > v.width - r * 2 - 40 ? -r - 28 : r + 28);
    const y = Math.min(v.height - r - 8, Math.max(r + 8, sy - r - 28));
    const local = { x: at.x - store.photoX(photo.id), y: at.y };
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = "#1b1b1b";
    ctx.fill();
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bmp, x - local.x * zoom, y - local.y * zoom, photo.w * zoom, photo.h * zoom);
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x - 5, y);
    ctx.moveTo(x + 5, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y - 5);
    ctx.moveTo(x, y + 5);
    ctx.lineTo(x, y + r);
    this.stroke(ctx, "#fff", 1);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    this.stroke(ctx, "#fff", 1.5);
  }
}
