import { ChevronDown, Maximize2 } from "lucide";
import { h, icon, iconButton } from "./ui";

export type View = "photo" | "atlas" | "model";
export type Dock = "textures" | "preview" | "properties";

export const VIEWS: [View, string][] = [
  ["photo", "Photo"],
  ["atlas", "Atlas"],
  ["model", "3D model"],
];
export const DOCKS: [Dock, string][] = [
  ["textures", "Textures"],
  ["preview", "Preview"],
  ["properties", "Properties"],
];

interface Saved {
  /** The view on the large stage. The other two sit beside it. */
  main: View;
  hidden: string[];
  closed: string[];
  side: number;
  dock: number;
  /** Height share of the upper of the two side views. */
  split: number;
}

const KEY = "peel-layout";
const fresh = (): Saved => ({ main: "photo", hidden: [], closed: [], side: 0, dock: 0, split: 0.5 });

const $ = (id: string) => document.getElementById(id) as HTMLElement;

/** Where every panel sits. Remembered between visits. */
class Layout {
  /** The view last worked in; the options bar follows it. */
  active: View = "photo";
  private saved = fresh();
  private listeners = new Set<() => void>();

  constructor() {
    try {
      this.saved = { ...fresh(), ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    } catch {
      // A damaged entry just means the default layout.
    }
  }

  on(fn: () => void): void {
    this.listeners.add(fn);
  }

  get main(): View {
    return this.saved.main;
  }

  shows(id: View | Dock): boolean {
    return id === this.saved.main || !this.saved.hidden.includes(id);
  }

  activate(view: View): void {
    if (view === this.active) return;
    this.active = view;
    this.apply();
  }

  promote(view: View): void {
    this.saved.hidden = this.saved.hidden.filter((v) => v !== view);
    this.saved.main = view;
    this.active = view;
    this.apply();
  }

  toggle(id: View | Dock): void {
    const { hidden } = this.saved;
    this.saved.hidden = hidden.includes(id) ? hidden.filter((v) => v !== id) : [...hidden, id];
    if (id === this.active) this.active = this.saved.main;
    this.apply();
  }

  reset(): void {
    this.saved = fresh();
    this.active = "photo";
    this.apply();
  }

  /** Adds the title bar of a view. The large-stage button swaps it with whatever is there. */
  dressView(id: View, title: HTMLElement, ...actions: HTMLElement[]): void {
    const label = VIEWS.find(([v]) => v === id)?.[1] ?? id;
    const swap = iconButton(Maximize2, `Show ${label} large`, () => this.promote(id));
    swap.classList.add("swap");
    const head = h("header", {}, title, h("div", { class: "actions" }, ...actions, swap));
    head.addEventListener("dblclick", (e) => {
      if (!(e.target as Element).closest("button, select")) this.promote(id);
    });
    const panel = $(id);
    panel.prepend(head);
    panel.addEventListener("pointerdown", () => this.activate(id), true);
  }

  /** Adds the title bar of a docked panel; clicking the title folds it. */
  dressDock(id: Dock, title: HTMLElement, ...actions: HTMLElement[]): void {
    const fold = h("button", { type: "button", class: "fold" }, icon(ChevronDown), title);
    fold.addEventListener("click", () => {
      const { closed } = this.saved;
      this.saved.closed = closed.includes(id) ? closed.filter((v) => v !== id) : [...closed, id];
      this.apply();
    });
    $(id).prepend(h("header", {}, fold, h("div", { class: "actions" }, ...actions)));
  }

  start(): void {
    this.splitter("split-side", (e, box) => {
      const dock = $("dock").offsetWidth;
      this.saved.side = Math.min(box.width - dock - 360, Math.max(240, box.right - dock - 4 - e.clientX));
    });
    this.splitter("split-dock", (e, box) => {
      this.saved.dock = Math.min(460, Math.max(240, box.right - e.clientX));
    });
    this.splitter("split-rows", (e, box) => {
      this.saved.split = Math.min(0.85, Math.max(0.15, (e.clientY - box.top) / box.height));
    });
    this.apply();
  }

  private splitter(id: string, move: (e: PointerEvent, box: DOMRect) => void): void {
    const el = $(id);
    el.addEventListener("pointerdown", (down) => {
      el.setPointerCapture(down.pointerId);
      const on = (e: PointerEvent) => {
        move(e, $("main").getBoundingClientRect());
        this.apply();
      };
      el.addEventListener("pointermove", on);
      el.addEventListener("lostpointercapture", () => el.removeEventListener("pointermove", on), { once: true });
    });
    el.addEventListener("dblclick", () => {
      if (id === "split-side") this.saved.side = 0;
      else if (id === "split-dock") this.saved.dock = 0;
      else this.saved.split = 0.5;
      this.apply();
    });
  }

  private apply(): void {
    const { main, closed, side, dock, split } = this.saved;
    const beside = VIEWS.map(([v]) => v).filter((v) => v !== main && this.shows(v));
    for (const [v] of VIEWS) {
      const el = $(v);
      const at = beside.indexOf(v);
      el.hidden = v !== main && at < 0;
      el.style.gridArea = v === main ? "main" : at === 1 ? "b" : "a";
      el.classList.toggle("large", v === main);
      el.classList.toggle("active", v === this.active);
    }
    let docked = 0;
    for (const [d] of DOCKS) {
      const el = $(d);
      const on = this.shows(d);
      el.hidden = !on;
      docked += Number(on);
      const folded = closed.includes(d);
      el.classList.toggle("folded", folded);
      el.querySelector(".fold")?.setAttribute("aria-expanded", String(!folded));
    }
    const root = $("main");
    root.dataset.side = String(beside.length);
    root.dataset.dock = docked ? "on" : "off";
    const set = (name: string, value: string | null) =>
      value ? root.style.setProperty(name, value) : root.style.removeProperty(name);
    set("--side", side ? `${side}px` : null);
    set("--dock", dock ? `${dock}px` : null);
    set("--upper", `${split}fr`);
    set("--lower", `${1 - split}fr`);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.saved));
    } catch {
      // Private windows may refuse; the layout still works for this visit.
    }
    for (const fn of this.listeners) fn();
  }
}

export const layout = new Layout();
