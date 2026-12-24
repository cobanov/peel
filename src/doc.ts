import type { Shape, Vec } from "./core/geometry";
import { naturalSize } from "./core/geometry";
import { DEFAULT_RELIEF, type Relief } from "./core/relief";
import { DEFAULT_SEAM, type Seam } from "./core/render";

export interface Photo {
  id: string;
  name: string;
  w: number;
  h: number;
}

/** Where a texture sits on the atlas. `nx`/`ny` say how often it repeats, `rot` counts quarter turns. */
export interface Place {
  x: number;
  y: number;
  nx: number;
  ny: number;
  rot: number;
}

export interface Rip {
  id: string;
  name: string;
  color: number;
  photo: string;
  shape: Shape;
  /** Size of one tile in pixels. While `auto` is on it follows the shape. */
  w: number;
  h: number;
  auto: boolean;
  seam: Seam;
  relief: Relief;
  place: Place;
}

export type Fit = "fill" | "tile" | "uv";

/** What covers one surface of the model. */
export interface Finish {
  rip: string;
  fit: Fit;
  scale: number;
  turn: number;
}

export type ModelKind = "house" | "box" | "cylinder" | "sphere" | "plane" | "file";

export interface Model {
  kind: ModelKind;
  file?: string;
  name?: string;
  finishes: Record<string, Finish>;
}

export interface Settings {
  snap: boolean;
  grid: number;
  padding: number;
  powerOfTwo: boolean;
}

export interface Doc {
  photos: Photo[];
  rips: Rip[];
  model: Model;
  settings: Settings;
}

export const COLORS = [
  "#ff7a59",
  "#ffc83d",
  "#5fd38d",
  "#4fb8ff",
  "#c49bff",
  "#ff8ec2",
  "#b8e04a",
  "#5ee0d8",
];

export const emptyDoc = (): Doc => ({
  photos: [],
  rips: [],
  model: { kind: "house", finishes: {} },
  settings: { snap: true, grid: 32, padding: 4, powerOfTwo: true },
});

// Not randomUUID: browsers hide it on plain http, such as a dev server on the local network.
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Size on the atlas, repeats and rotation included. */
export function placedSize(r: Rip): { w: number; h: number } {
  const w = Math.max(1, Math.round(r.w * r.place.nx));
  const h = Math.max(1, Math.round(r.h * r.place.ny));
  return r.place.rot % 2 ? { w: h, h: w } : { w, h };
}

type Listener = () => void;

/**
 * The document, its history and the selection. Views change `doc` directly and call `touch` while
 * something is moving, then `commit` once it settles, so a whole drag is a single undo step.
 */
class Store {
  doc = emptyDoc();
  selection: string[] = [];
  live = false;
  private history: string[] = [JSON.stringify(this.doc)];
  private at = 0;
  private listeners = new Set<Listener>();
  private committed = new Set<Listener>();

  on(fn: Listener): void {
    this.listeners.add(fn);
  }

  onCommit(fn: Listener): void {
    this.committed.add(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  touch(live = true): void {
    this.live = live;
    this.emit();
  }

  commit(): void {
    this.live = false;
    const snap = JSON.stringify(this.doc);
    if (snap !== this.history[this.at]) {
      this.history = [...this.history.slice(0, this.at + 1), snap].slice(-200);
      this.at = this.history.length - 1;
      for (const fn of this.committed) fn();
    }
    this.emit();
  }

  /** Drops whatever changed since the last commit. */
  revert(): void {
    this.restore(this.at);
  }

  load(doc: Doc): void {
    this.doc = doc;
    this.selection = doc.rips.length ? [doc.rips[doc.rips.length - 1].id] : [];
    this.history = [JSON.stringify(doc)];
    this.at = 0;
    this.live = false;
    for (const fn of this.committed) fn();
    this.emit();
  }

  private restore(index: number): void {
    this.at = index;
    this.doc = JSON.parse(this.history[index]) as Doc;
    this.selection = this.selection.filter((id) => this.rip(id));
    this.live = false;
    for (const fn of this.committed) fn();
    this.emit();
  }

  /** Whether the document or any step of its history still mentions an id. */
  remembers(id: string): boolean {
    return this.history.findLast((snap) => snap.includes(id)) !== undefined;
  }

  get canUndo(): boolean {
    return this.at > 0;
  }

  get canRedo(): boolean {
    return this.at < this.history.length - 1;
  }

  undo(): void {
    if (this.canUndo) this.restore(this.at - 1);
  }

  redo(): void {
    if (this.canRedo) this.restore(this.at + 1);
  }

  rip(id: string | undefined): Rip | undefined {
    return this.doc.rips.find((r) => r.id === id);
  }

  photo(id: string): Photo | undefined {
    return this.doc.photos.find((p) => p.id === id);
  }

  /** The texture the properties panel shows: the last one selected. */
  get active(): Rip | undefined {
    return this.rip(this.selection[this.selection.length - 1]);
  }

  get selected(): Rip[] {
    return this.doc.rips.filter((r) => this.selection.includes(r.id));
  }

  select(ids: string[]): void {
    this.selection = ids;
    this.emit();
  }

  toggle(id: string): void {
    this.select(
      this.selection.includes(id)
        ? this.selection.filter((s) => s !== id)
        : [...this.selection, id],
    );
  }

  /** Photos lie side by side. This is the left edge of one in that row. */
  photoX(id: string): number {
    let x = 0;
    for (const p of this.doc.photos) {
      if (p.id === id) return x;
      x += p.w + 80;
    }
    return x;
  }

  fitSize(rip: Rip): void {
    const photo = this.photo(rip.photo);
    if (!photo || !rip.auto) return;
    const size = naturalSize(rip.shape, photo.w, photo.h);
    rip.w = size.w;
    rip.h = size.h;
  }

  /** First free spot to the right of everything already on the atlas. */
  private freeSpot(): Vec {
    let x = 0;
    for (const r of this.doc.rips) x = Math.max(x, r.place.x + placedSize(r).w);
    const { grid, padding } = this.doc.settings;
    return { x: x ? Math.ceil((x + padding * 2) / grid) * grid : 0, y: 0 };
  }

  addRip(photo: string, shape: Shape): Rip {
    const used = new Set(this.doc.rips.map((r) => r.name));
    let n = 1;
    while (used.has(`texture ${n}`)) n++;
    const rip: Rip = {
      id: uid(),
      name: `texture ${n}`,
      color: this.doc.rips.length % COLORS.length,
      photo,
      shape,
      w: 64,
      h: 64,
      auto: true,
      seam: { ...DEFAULT_SEAM },
      relief: { ...DEFAULT_RELIEF },
      place: { ...this.freeSpot(), nx: 1, ny: 1, rot: 0 },
    };
    this.fitSize(rip);
    this.doc.rips.push(rip);
    this.selection = [rip.id];
    return rip;
  }

  duplicate(): void {
    const copies = this.selected.map((r) => {
      const copy = structuredClone(r);
      copy.id = uid();
      copy.name = `${r.name} copy`;
      copy.color = this.doc.rips.length % COLORS.length;
      Object.assign(copy.place, this.freeSpot());
      this.doc.rips.push(copy);
      return copy.id;
    });
    if (!copies.length) return;
    this.selection = copies;
    this.commit();
  }

  removeSelected(): void {
    if (!this.selection.length) return;
    const gone = new Set(this.selection);
    this.doc.rips = this.doc.rips.filter((r) => !gone.has(r.id));
    this.dropLooseFinishes();
    this.selection = [];
    this.commit();
  }

  removePhoto(id: string): void {
    this.doc.photos = this.doc.photos.filter((p) => p.id !== id);
    this.doc.rips = this.doc.rips.filter((r) => r.photo !== id);
    this.dropLooseFinishes();
    this.selection = this.selection.filter((s) => this.rip(s));
    this.commit();
  }

  private dropLooseFinishes(): void {
    const { finishes } = this.doc.model;
    for (const key of Object.keys(finishes)) if (!this.rip(finishes[key].rip)) delete finishes[key];
  }
}

export const store = new Store();
