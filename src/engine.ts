import { fetchModel } from "./depth-model";
import { store, type Rip } from "./doc";
import { bitmaps, blobs } from "./files";
import { toast } from "./ui";
import type { FromWorker, Looking, MapName, ToWorker } from "./worker";

/** The rendered pixels of one texture. `full` is false while it is only a drag preview. */
export interface Surface {
  canvas: HTMLCanvasElement;
  /** Normal, roughness, occlusion and height, for textures with relief. */
  maps: Record<MapName, HTMLCanvasElement> | null;
  version: number;
  full: boolean;
}

/** Pixel budget while something is being dragged, small enough to keep up with the pointer. */
const PREVIEW_PIXELS = 70_000;

/** Quiet time after a drag before full renders start. They can take seconds and block previews. */
const SETTLE_MS = 250;

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);

const surfaces = new Map<string, Surface>();
const done = new Map<string, string>();
const known = new Set<string>();
const listeners = new Set<(id: string) => void>();
let running: { id: string; key: string } | null = null;
let idle: (() => void)[] = [];
let movedAt = -Infinity;
let timer = 0;

export type Layer = "color" | MapName;
export const layerOf = (s: Surface, layer: Layer) => (layer === "color" ? s.canvas : s.maps?.[layer]);

export const surface = (id: string) => surfaces.get(id);
export const onRender = (fn: (id: string) => void) => listeners.add(fn);

/** The depth model is only fetched when a texture asks for it. */
let model: "none" | "coming" | "here" | "failed" = "none";
const wantsModel = (r: Rip) => r.relief.on && r.relief.from === "shapes";

async function getModel(): Promise<void> {
  model = "coming";
  let shown = -1;
  try {
    const bytes = await fetchModel((share) => {
      const percent = Math.floor(share * 20) * 5;
      if (percent === shown) return;
      shown = percent;
      toast(`Getting the depth model, ${percent}% of 27 MB. Only needed once.`);
    });
    send({ type: "model", bytes }, [bytes]);
    model = "here";
  } catch (error) {
    console.error("Depth model", error);
    model = "failed";
    toast("The depth model could not be downloaded. Depth comes from brightness instead.", true);
  }
  pump();
}

/** Another go after a failed download, when the person picks the option again. */
export function retryModel(): void {
  if (model !== "failed") return;
  model = "none";
  for (const r of store.doc.rips) if (wantsModel(r)) done.delete(r.id);
}

const keyOf = (r: Rip) => JSON.stringify([r.photo, r.shape, r.w, r.h, r.seam, r.relief.on && r.relief]);

/** Renders whatever is out of date, one job at a time and the active texture first. */
function pump(): void {
  if (running) return;
  const rest = movedAt + SETTLE_MS - performance.now();
  const preview = store.live || rest > 0;
  const order = [...store.doc.rips].sort(
    (a, b) => Number(store.selection.includes(b.id)) - Number(store.selection.includes(a.id)),
  );
  let missing = false;
  for (const rip of order) {
    const bitmap = bitmaps.get(rip.photo);
    if (!bitmap) continue;
    if (wantsModel(rip) && model === "none") void getModel();
    // Until the model is here, brightness stands in for it.
    const stopgap = wantsModel(rip) && model === "coming";
    if (stopgap) missing = true;
    const key = (stopgap ? "?" : "") + keyOf(rip);
    const last = done.get(rip.id);
    if (last === key) continue;
    if (preview && last === `~${key}`) continue;
    if (!known.has(rip.photo)) {
      known.add(rip.photo);
      void createImageBitmap(bitmap)
        .then((copy) => send({ type: "photo", id: rip.photo, bitmap: copy }, [copy]))
        .catch((error) => console.error("The photo could not be copied", error))
        .then(() => {
          running = null;
          pump();
        });
      running = { id: "", key: "" };
      return;
    }
    const k = preview ? Math.min(1, Math.sqrt(PREVIEW_PIXELS / (rip.w * rip.h))) : 1;
    running = { id: rip.id, key: k < 1 ? `~${key}` : key };
    send({
      type: "render",
      id: rip.id,
      photo: rip.photo,
      shape: rip.shape,
      w: Math.max(4, Math.round(rip.w * k)),
      h: Math.max(4, Math.round(rip.h * k)),
      seam: rip.seam,
      relief: rip.relief,
      full: k === 1,
    });
    return;
  }
  if (preview) {
    clearTimeout(timer);
    if (!store.live) timer = window.setTimeout(pump, rest);
    return;
  }
  // An export waits for the real thing.
  if (missing) return;
  const waiting = idle;
  idle = [];
  for (const fn of waiting) fn();
}

function paint(canvas: HTMLCanvasElement, bitmap: ImageBitmap): HTMLCanvasElement {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

worker.onmessage = ({ data }: MessageEvent<FromWorker | Looking>) => {
  if ("looking" in data) {
    toast("Looking for shapes in the texture");
    return;
  }
  const job = running;
  running = null;
  if (job && data.bitmap) {
    let s = surfaces.get(data.id);
    if (!s) {
      s = { canvas: document.createElement("canvas"), maps: null, version: 0, full: false };
      surfaces.set(data.id, s);
    }
    paint(s.canvas, data.bitmap);
    if (data.maps) {
      const canvas = () => document.createElement("canvas");
      s.maps ??= { normal: canvas(), orm: canvas(), height: canvas() };
      for (const name of ["normal", "orm", "height"] as const) paint(s.maps[name], data.maps[name]);
    } else s.maps = null;
    s.version++;
    s.full = !job.key.startsWith("~");
    if (data.problem) toast(data.problem, true);
    done.set(data.id, job.key);
    document.documentElement.dataset.renderMs = data.ms.toFixed(0);
    for (const fn of listeners) fn(data.id);
  } else if (job) {
    // Not tried again until something about it changes.
    done.set(job.id, job.key);
    toast(`${store.rip(job.id)?.name ?? "A texture"} could not be made. Try a smaller size.`, true);
  }
  pump();
};

worker.onerror = (e) => toast(`Textures cannot be made in this browser. ${e.message ?? ""}`, true);

/** Resolves once every texture is rendered at full size, for exports. */
export function settled(): Promise<void> {
  return new Promise((resolve) => {
    idle.push(resolve);
    movedAt = -Infinity;
    pump();
  });
}

store.on(() => {
  if (store.live) movedAt = performance.now();
  pump();
});

// Photos are large. Let go of everything that neither the document nor undo can bring back.
store.onCommit(() => {
  for (const id of [...blobs.keys()]) {
    if (store.remembers(id)) continue;
    blobs.delete(id);
    bitmaps.get(id)?.close();
    bitmaps.delete(id);
    if (known.delete(id)) send({ type: "forget", id });
  }
  for (const id of [...surfaces.keys()]) {
    if (store.remembers(id)) continue;
    surfaces.delete(id);
    done.delete(id);
  }
});
