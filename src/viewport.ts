import type { Vec } from "./core/geometry";
import { tools } from "./tools";
import { createWheelSense } from "./wheel";

export interface Point extends Vec {
  /** Position inside the canvas in CSS pixels. `x`/`y` are in the pane's own units. */
  sx: number;
  sy: number;
  e: PointerEvent;
}

export interface Drag {
  move(p: Point): void;
  end?(p: Point): void;
  cancel?(): void;
}

export interface Scene {
  draw(ctx: CanvasRenderingContext2D, view: Viewport): void;
  down(p: Point): Drag | null;
  hover?(p: Point): string;
  double?(p: Point): void;
  /** The texture at a point, for the right-click menu. */
  pick?(p: Point): string | undefined;
}


/** A canvas you can pan and zoom, by mouse, trackpad or touch. */
export class Viewport {
  readonly canvas = document.createElement("canvas");
  scale = 1;
  ox = 0;
  oy = 0;
  width = 0;
  height = 0;
  /** Finger or pencil: targets need to be larger. */
  coarse = false;
  /** Set once someone pans or zooms, so automatic framing leaves their view alone. */
  moved = false;
  onResize?: () => void;
  /** A right click that did not turn into a drag, with the texture under it. */
  onMenu?: (rip: string | undefined, at: { x: number; y: number }) => void;
  /** Called after every repaint, with the zoom as it is now. */
  onPaint?: () => void;
  private ctx: CanvasRenderingContext2D;
  private drag: Drag | null = null;
  private pointers = new Map<number, Point>();
  private pressed = { sx: 0, sy: 0 };
  private queued = false;
  private space = false;

  constructor(
    private host: HTMLElement,
    private scene: Scene,
  ) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw on a canvas.");
    this.ctx = ctx;
    host.prepend(this.canvas);
    new ResizeObserver(() => this.resize()).observe(host);
    this.bind();
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (this.width) {
      this.ox += (w - this.width) / 2;
      this.oy += (h - this.height) / 2;
    }
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.onResize?.();
    this.paint();
  }

  redraw(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.paint();
    });
  }

  private paint(): void {
    if (!this.width) return;
    const dpr = this.canvas.width / this.width;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.scene.draw(this.ctx, this);
    this.onPaint?.();
  }

  sx = (x: number) => x * this.scale + this.ox;
  sy = (y: number) => y * this.scale + this.oy;

  zoomAt(sx: number, sy: number, k: number): void {
    const next = Math.min(64, Math.max(0.01, this.scale * k));
    this.ox = sx - ((sx - this.ox) / this.scale) * next;
    this.oy = sy - ((sy - this.oy) / this.scale) * next;
    this.scale = next;
    this.moved = true;
    this.redraw();
  }

  fit(x: number, y: number, w: number, h: number, margin = 48, max = 4): void {
    if (!this.width || w <= 0 || h <= 0) return;
    this.scale = Math.min(
      max,
      Math.max(0.01, (this.width - margin * 2) / w),
      Math.max(0.01, (this.height - margin * 2) / h),
    );
    this.ox = this.width / 2 - (x + w / 2) * this.scale;
    this.oy = this.height / 2 - (y + h / 2) * this.scale;
    this.moved = false;
    this.redraw();
  }

  private point(e: PointerEvent): Point {
    const box = this.canvas.getBoundingClientRect();
    const sx = e.clientX - box.left;
    const sy = e.clientY - box.top;
    return { sx, sy, x: (sx - this.ox) / this.scale, y: (sy - this.oy) / this.scale, e };
  }

  /** Zooms about the middle of the pane. */
  zoom(k: number): void {
    this.zoomAt(this.width / 2, this.height / 2, k);
  }

  /** Drag sideways to zoom smoothly, or click for a step. */
  private scrub(start: Point): Drag {
    let last = start.sx;
    let far = 0;
    return {
      move: (p) => {
        far = Math.max(far, Math.abs(p.sx - start.sx));
        if (far > 4) this.zoomAt(start.sx, start.sy, Math.exp((p.sx - last) * 0.01));
        last = p.sx;
      },
      end: (p) => {
        if (far <= 4) this.zoomAt(p.sx, p.sy, p.e.altKey ? 1 / 1.6 : 1.6);
      },
    };
  }

  pan(start: Point): Drag {
    let last = start;
    return {
      move: (p) => {
        this.ox += p.sx - last.sx;
        this.oy += p.sy - last.sy;
        last = p;
        this.moved = true;
        this.redraw();
      },
    };
  }

  private bind(): void {
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("pointerdown", (e) => {
      this.coarse = e.pointerType !== "mouse";
      const p = this.point(e);
      this.pointers.set(e.pointerId, p);
      c.setPointerCapture(e.pointerId);
      if (this.pointers.size === 2) {
        this.drag?.cancel?.();
        this.drag = null;
        return;
      }
      if (this.pointers.size > 2) return;
      this.pressed = p;
      const panning = e.button > 0 || this.space || tools.current === "hand";
      if (panning) this.drag = this.pan(p);
      else this.drag = tools.current === "zoom" ? this.scrub(p) : this.scene.down(p);
      if (panning) c.style.cursor = "grabbing";
    });
    c.addEventListener("pointermove", (e) => {
      const p = this.point(e);
      const before = this.pointers.get(e.pointerId);
      if (!before) {
        const still = this.space || tools.current === "hand";
        if (still) c.style.cursor = "grab";
        else if (tools.current === "zoom") c.style.cursor = e.altKey ? "zoom-out" : "zoom-in";
        else c.style.cursor = this.scene.hover?.(p) ?? "default";
        return;
      }
      if (this.pointers.size === 2) {
        const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1];
        if (other) {
          const d0 = Math.hypot(before.sx - other.sx, before.sy - other.sy);
          const d1 = Math.hypot(p.sx - other.sx, p.sy - other.sy);
          this.ox += (p.sx - before.sx) / 2;
          this.oy += (p.sy - before.sy) / 2;
          this.zoomAt((p.sx + other.sx) / 2, (p.sy + other.sy) / 2, d1 / Math.max(1, d0));
        }
      } else {
        this.drag?.move(p);
      }
      this.pointers.set(e.pointerId, p);
    });
    const release = (e: PointerEvent, cancelled: boolean) => {
      if (!this.pointers.delete(e.pointerId)) return;
      const drag = this.drag;
      this.drag = null;
      if (cancelled) drag?.cancel?.();
      else {
        const p = this.point(e);
        drag?.end?.(p);
        const { sx, sy } = this.pressed;
        if (e.button === 2 && Math.hypot(p.sx - sx, p.sy - sy) < 4) {
          this.onMenu?.(this.scene.pick?.(p), { x: e.clientX, y: e.clientY });
        }
      }
      this.redraw();
    };
    c.addEventListener("pointerup", (e) => release(e, false));
    c.addEventListener("pointercancel", (e) => release(e, true));
    c.addEventListener("dblclick", (e) => this.scene.double?.(this.point(e as PointerEvent)));
    const isWheel = createWheelSense();
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const box = c.getBoundingClientRect();
        const wheel = isWheel(e);
        if (e.ctrlKey || e.metaKey || wheel) {
          const way = Math.sign(e.deltaY);
          const d = !wheel ? e.deltaY : e.deltaMode === 1 ? e.deltaY * 30 : way * Math.max(40, Math.abs(e.deltaY));
          const k = Math.exp(-d * (wheel ? 0.0016 : 0.01));
          this.zoomAt(e.clientX - box.left, e.clientY - box.top, k);
        } else {
          this.ox -= e.deltaX;
          this.oy -= e.deltaY;
          this.moved = true;
          this.redraw();
        }
      },
      { passive: false },
    );
    window.addEventListener("keydown", (e) => {
      if (e.code !== "Space" || isTyping(e.target)) return;
      if (!(e.target instanceof HTMLButtonElement)) e.preventDefault();
      this.space = true;
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this.space = false;
    });
  }
}

export function isTyping(target: EventTarget | null): boolean {
  return (
    (target instanceof HTMLInputElement && target.type !== "range" && target.type !== "checkbox") ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}
