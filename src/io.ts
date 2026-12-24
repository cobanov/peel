import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { overlaps } from "./core/pack";
import { DEFAULT_RELIEF, turnNormals } from "./core/relief";
import { DEFAULT_SEAM } from "./core/render";
import { emptyDoc, placedSize, store, uid, type Doc, type Rip } from "./doc";
import { settled, surface, type Layer, type Surface } from "./engine";
import { bitmaps, blobs, decodePhoto } from "./files";
import { toast } from "./ui";
import { boxOf, drawPlaced, sheet } from "./views/atlas";

export function download(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

const png = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The image is too large to export."))), "image/png"),
  );

const safe = (name: string) => name.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-") || "texture";

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

export async function addPhoto(blob: Blob, name: string): Promise<string> {
  const bitmap = await decodePhoto(blob).catch(() => {
    throw new Error(`${name} could not be opened as an image.`);
  });
  const id = uid();
  blobs.set(id, blob);
  bitmaps.set(id, bitmap);
  store.doc.photos.push({ id, name, w: bitmap.width, h: bitmap.height });
  store.commit();
  return id;
}

export async function addModel(blob: Blob, name: string): Promise<void> {
  const id = uid();
  blobs.set(id, blob);
  store.doc.model = { kind: "file", file: id, name, finishes: {} };
  store.commit();
}

/** One channel of a picture as shades of grey. */
function channel(src: HTMLCanvasElement, index: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The image is too large to export.");
  ctx.drawImage(src, 0, 0);
  const image = ctx.getImageData(0, 0, src.width, src.height);
  for (let i = 0; i < image.data.length; i += 4) image.data.fill(image.data[i + index], i, i + 3);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** The maps as files, one per map, because every engine packs them in its own way. */
async function mapFiles(name: string, maps: NonNullable<Surface["maps"]>): Promise<Record<string, Uint8Array>> {
  const file = async (canvas: HTMLCanvasElement) => bytes(await png(canvas));
  return {
    [`${name}_normal.png`]: await file(maps.normal),
    [`${name}_roughness.png`]: await file(channel(maps.orm, 1)),
    [`${name}_ao.png`]: await file(channel(maps.orm, 0)),
    [`${name}_height.png`]: await file(maps.height),
  };
}

/** One PNG per texture, plus one per map. A single file is saved as is, several go into a zip. */
export async function exportTextures(ids: string[]): Promise<void> {
  await settled();
  const files: Record<string, Uint8Array> = {};
  let name = "";
  for (const id of ids) {
    const rip = store.rip(id);
    const s = surface(id);
    if (!rip || !s) continue;
    name = safe(rip.name);
    for (let n = 2; files[`${name}.png`]; n++) name = `${safe(rip.name)}-${n}`;
    files[`${name}.png`] = await bytes(await png(s.canvas));
    if (s.maps) Object.assign(files, await mapFiles(name, s.maps));
  }
  const all = Object.entries(files);
  if (!all.length) return;
  if (all.length === 1) download(new Blob([all[0][1] as BlobPart], { type: "image/png" }), all[0][0]);
  else {
    const zip = new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" });
    download(zip, ids.length === 1 ? `${name}.zip` : "textures.zip");
  }
}

/** What stands in for a texture without relief, and for the gaps: flat, matt and open to the light. */
const PLAIN: Record<Layer, string> = { color: "transparent", normal: "#8080ff", orm: "#ffeb00", height: "#808080" };

function blank(w: number, h: number, layer: Layer) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The atlas is too large for this browser.");
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = PLAIN[layer];
  ctx.fillRect(0, 0, w, h);
  return { canvas, ctx };
}

/** One texture the way it lies on the atlas, repeated and turned. */
function placed(r: Rip, layer: Layer): HTMLCanvasElement {
  const { w, h } = placedSize(r);
  const { canvas, ctx } = blank(w, h, layer);
  ctx.imageSmoothingEnabled = true;
  drawPlaced(ctx, r, 0, 0, 1, layer);
  if (layer === "normal" && r.place.rot % 4) {
    const image = ctx.getImageData(0, 0, w, h);
    turnNormals(image.data, r.place.rot);
    ctx.putImageData(image, 0, 0);
  }
  return canvas;
}

/** Edge pixels are repeated into the padding so neighbours do not bleed in when the engine shrinks the atlas. */
function renderAtlas(layer: Layer): HTMLCanvasElement {
  const s = sheet();
  const { canvas, ctx } = blank(s.w, s.h, layer);
  const pad = store.doc.settings.padding;
  const pieces = store.doc.rips.map((r) => ({ one: placed(r, layer), x: r.place.x - s.x, y: r.place.y - s.y }));
  for (const { one, x, y } of pad ? pieces : []) {
    const { width: w, height: h } = one;
    for (const [ox, sx, sw] of [[-pad, 0, 1], [0, 0, w], [w, w - 1, 1]]) {
      for (const [oy, sy, sh] of [[-pad, 0, 1], [0, 0, h], [h, h - 1, 1]]) {
        if (sw === w && sh === h && ox === 0 && oy === 0) continue;
        ctx.drawImage(one, sx, sy, sw, sh, x + ox, y + oy, ox === 0 ? w : pad, oy === 0 ? h : pad);
      }
    }
  }
  // Textures last, so one texture's padding never covers its neighbour.
  for (const { one, x, y } of pieces) {
    ctx.clearRect(x, y, one.width, one.height);
    ctx.drawImage(one, x, y);
  }
  return canvas;
}

/** The atlas as a PNG, the same for every map in use, and a JSON file with each texture's place. */
export async function exportAtlas(): Promise<void> {
  const { rips } = store.doc;
  for (const [i, a] of rips.entries()) {
    const b = rips.slice(i + 1).find((other) => overlaps(boxOf(a), boxOf(other)));
    if (b) throw new Error(`${a.name} and ${b.name} overlap on the atlas. Press Pack, then export again.`);
  }
  await settled();
  const s = sheet();
  const relief = rips.some((r) => surface(r.id)?.maps);
  const maps = relief
    ? await mapFiles("atlas", {
        normal: renderAtlas("normal"),
        orm: renderAtlas("orm"),
        height: renderAtlas("height"),
      })
    : {};
  const map = {
    image: "atlas.png",
    maps: Object.keys(maps),
    width: s.w,
    height: s.h,
    textures: rips.map((r) => {
      const { w, h } = placedSize(r);
      const x = r.place.x - s.x;
      const y = r.place.y - s.y;
      return {
        name: r.name,
        x,
        y,
        width: w,
        height: h,
        uv: [x / s.w, y / s.h, (x + w) / s.w, (y + h) / s.h],
      };
    }),
  };
  const files = {
    "atlas.png": await bytes(await png(renderAtlas("color"))),
    ...maps,
    "atlas.json": strToU8(JSON.stringify(map, null, 2)),
  };
  download(new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" }), "atlas.zip");
}

const fileIds = (doc: Doc) => [...doc.photos.map((p) => p.id), ...(doc.model.file ? [doc.model.file] : [])];

/** A project is a zip with the document and the original photos and model. */
export async function packProject(): Promise<Blob> {
  const files: Record<string, Uint8Array> = {
    "project.json": strToU8(JSON.stringify({ version: 1, doc: store.doc })),
  };
  for (const id of fileIds(store.doc)) {
    const blob = blobs.get(id);
    if (blob) files[`files/${id}`] = await bytes(blob);
  }
  return new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" });
}

export async function openProject(file: Blob): Promise<void> {
  let doc: Doc;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(await bytes(file));
    doc = JSON.parse(strFromU8(files["project.json"])).doc;
    if (!Array.isArray(doc.photos) || !Array.isArray(doc.rips)) throw new Error();
  } catch {
    throw new Error("This is not a Peel project file.");
  }
  await adoptDoc(doc, (id) => (files[`files/${id}`] ? new Blob([files[`files/${id}`] as BlobPart]) : undefined));
}

/** Loads a document with its files. Returns the names of photos that could not be opened. */
async function adoptDoc(doc: Doc, read: (id: string) => Blob | undefined): Promise<string[]> {
  const base = emptyDoc();
  const full: Doc = {
    ...base,
    ...doc,
    model: { ...base.model, ...doc.model },
    settings: { ...base.settings, ...doc.settings },
  };
  const opened = new Map<string, ImageBitmap>();
  const lost: string[] = [];
  for (const p of full.photos) {
    const blob = read(p.id);
    const bitmap = blob && (await decodePhoto(blob).catch(() => null));
    if (bitmap) opened.set(p.id, bitmap);
    else lost.push(p.name);
  }
  full.photos = full.photos.filter((p) => opened.has(p.id));
  full.rips = full.rips
    .filter((r) => opened.has(r.photo))
    .map((r) => ({
      ...r,
      seam: { ...DEFAULT_SEAM, ...r.seam },
      // Projects from before 1.1 have none, and should look the way they were left.
      relief: { ...DEFAULT_RELIEF, ...(r.relief ?? { on: false }) },
    }));
  // All at once, right before the document that needs them.
  for (const id of fileIds(full)) {
    const blob = read(id);
    if (blob) blobs.set(id, blob);
  }
  for (const [id, bitmap] of opened) bitmaps.set(id, bitmap);
  store.load(full);
  if (lost.length) toast(`${lost.join(", ")} could not be opened and was left out.`, true);
  return lost;
}

// Autosave. The browser keeps the last session, so a crash or a closed tab loses nothing.

const database = new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open("peel", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("session");
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
database.catch(() => {});

const wait = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** A private window in Safari neither stores a photo nor refuses it. It never answers, and then blocks the next visit. */
const answer = <T>(work: Promise<T>, ms: number) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The storage does not answer")), ms)),
  ]);

/** Files the database already has. They never change, so each is written once. */
let stored = new Set<string>();
let timer = 0;
let warned = false;
/** Set while a save hangs. More of them would only queue up behind it. */
let stuck = false;

async function save(): Promise<void> {
  clearTimeout(timer);
  timer = 0;
  if (stuck) return;
  try {
    const tx = (await database).transaction("session", "readwrite");
    const box = tx.objectStore("session");
    const keep = new Set(fileIds(store.doc));
    box.put(JSON.stringify(store.doc), "doc");
    for (const id of keep) {
      const blob = blobs.get(id);
      if (blob && !stored.has(id)) box.put(blob, id);
    }
    for (const id of stored) if (!keep.has(id)) box.delete(id);
    // Without waiting for more requests, so it still goes through while the tab is closing.
    tx.commit();
    const written = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    await answer(written, 15_000).catch((error) => {
      if (!tx.error) {
        stuck = true;
        void written.catch(() => {}).then(() => {
          stuck = false;
          autosave();
        });
      }
      throw error;
    });
    stored = keep;
    warned = false;
  } catch (error) {
    console.warn("Autosave failed", error);
    if (!warned) toast("The browser could not keep your work. Use File, Save project.", true);
    warned = true;
  }
}

export function autosave(): void {
  clearTimeout(timer);
  timer = window.setTimeout(save, 600);
}

const flush = () => {
  if (timer) void save();
};
window.addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flush();
});

/**
 * Two tabs saving to one place would erase each other's work, so only the first one saves. Says
 * whether this tab is it.
 */
export function claimSession(): Promise<boolean> {
  // shortcut: browsers offer locks on https and localhost only. On plain http every tab saves.
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks
      // Wait a moment: after a reload the old page may not have let go yet.
      .request("peel-session", { signal: AbortSignal.timeout(1000) }, () => {
        resolve(true);
        return new Promise(() => {});
      })
      .catch(() => resolve(false));
  });
}

/** Opens what was left last time. False when the storage does not answer, and then nothing may be saved over it. */
export async function restoreSession(): Promise<boolean> {
  const count = database.then((db) => wait(db.transaction("session").objectStore("session").count()));
  try {
    await answer(count, 5000);
  } catch (error) {
    console.warn("No storage", error);
    toast("This browser window does not keep your work. Use File, Save project.", true);
    return false;
  }
  try {
    const box = (await database).transaction("session").objectStore("session");
    const [keys, values] = await Promise.all([wait(box.getAllKeys()), wait(box.getAll())]);
    const saved = new Map(keys.map((k, i) => [String(k), values[i]]));
    const text = saved.get("doc");
    saved.delete("doc");
    stored = new Set(saved.keys());
    if (typeof text !== "string") return true;
    const doc = JSON.parse(text) as Doc;
    if (!doc.photos.length) return true;
    const lost = await adoptDoc(doc, (id) => saved.get(id));
    if (!lost.length) toast("Picked up where you left off");
  } catch (error) {
    console.warn("Could not restore the last session", error);
  }
  return true;
}
