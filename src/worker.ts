import type { Shape } from "./core/geometry";
import { buildMips, toRgba, type Rgba, type Tex } from "./core/image";
import { reliefMaps, type Depth, type Relief, type Wrap } from "./core/relief";
import { renderRip, type Seam } from "./core/render";

export type ToWorker =
  | { type: "photo"; id: string; bitmap: ImageBitmap }
  | { type: "forget"; id: string }
  | { type: "model"; bytes: ArrayBuffer }
  | {
      type: "render";
      id: string;
      photo: string;
      shape: Shape;
      w: number;
      h: number;
      seam: Seam;
      relief: Relief;
      /** False for a quick look during a drag, which makes do with the depth from before. */
      full: boolean;
    };

export type MapName = "normal" | "orm" | "height";

/** `bitmap` is null when the texture could not be made, `maps` when it has no relief. */
export type FromWorker = {
  id: string;
  bitmap: ImageBitmap | null;
  maps: Record<MapName, ImageBitmap> | null;
  ms: number;
  /** Something the person should know, although there is a result. */
  problem?: string;
};

/** Sent before the model starts on a texture, because that takes a few seconds. */
export type Looking = { looking: true };

const photos = new Map<string, Rgba[]>();
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker | Looking, transfer?: Transferable[]): void;
};

function readPhoto(bitmap: ImageBitmap): Rgba[] {
  const { width: w, height: h } = bitmap;
  const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No canvas for the photo.");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return buildMips({ w, h, data: ctx.getImageData(0, 0, w, h).data });
}

const picture = ({ w, h, data }: Rgba) =>
  createImageBitmap(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, w, h));

/** The last two pictures, usually a drag preview and the full one, so relief sliders need no new cut. */
let recent: { key: string; tex: Tex }[] = [];
const KEEP_PIXELS = 2048 * 2048;

type Job = Extract<ToWorker, { type: "render" }>;
type Result = Pick<FromWorker, "bitmap" | "maps" | "problem">;

const cutKey = ({ photo, shape, w, h, seam }: Job) => JSON.stringify([photo, shape, w, h, seam]);

function cut(job: Job): Tex {
  const { photo, shape, w, h, seam } = job;
  const key = cutKey(job);
  const known = recent.find((r) => r.key === key);
  if (known) return known.tex;
  const mips = photos.get(photo);
  if (!mips) throw new Error("The photo did not arrive.");
  const tex = renderRip(mips, shape, w, h, seam);
  if (w * h <= KEEP_PIXELS) recent = [{ key, tex }, ...recent].slice(0, 2);
  return tex;
}

/** What the model saw in each texture. Small, but only the latest few are worth keeping. */
const seen = new Map<string, { key: string; photo: string; depth: Depth }>();
const KEEP_DEPTHS = 32;
let model: Promise<typeof import("./depth")> | null = null;

async function depthOf(job: Job, bitmap: ImageBitmap, wrap: Wrap): Promise<Depth | null> {
  const key = cutKey(job);
  const known = seen.get(job.id);
  if (!job.full || !model || known?.key === key) return known?.depth ?? null;
  scope.postMessage({ looking: true });
  const { seeDepth } = await model;
  const depth = await seeDepth(bitmap, wrap);
  seen.delete(job.id);
  seen.set(job.id, { key, photo: job.photo, depth });
  if (seen.size > KEEP_DEPTHS) seen.delete([...seen.keys()][0]);
  return depth;
}

async function render(job: Job): Promise<Result> {
  const tex = cut(job);
  const bitmap = await picture(toRgba(tex));
  if (!job.relief.on) return { bitmap, maps: null };
  const repeats = job.seam.mode !== "off";
  const wrap = { x: repeats && job.seam.axis !== "y", y: repeats && job.seam.axis !== "x" };
  let depth: Depth | null = null;
  let problem: string | undefined;
  if (job.relief.from === "shapes") {
    try {
      depth = await depthOf(job, bitmap, wrap);
    } catch (error) {
      console.error("Depth model", error);
      problem = "The depth model does not run in this browser. Depth comes from brightness instead.";
    }
  }
  const maps = reliefMaps(tex, job.relief, wrap, depth);
  const [normal, orm, height] = await Promise.all([picture(maps.normal), picture(maps.orm), picture(maps.height)]);
  return { bitmap, maps: { normal, orm, height }, problem };
}

scope.onmessage = async ({ data }) => {
  if (data.type === "forget") {
    photos.delete(data.id);
    recent = [];
    for (const [id, s] of seen) if (s.photo === data.id) seen.delete(id);
    return;
  }
  if (data.type === "model") {
    model = import("./depth").then((depth) => {
      depth.loadModel(data.bytes);
      return depth;
    });
    // Reported by the render that needs it.
    model.catch(() => undefined);
    return;
  }
  const start = performance.now();
  let made: Result = { bitmap: null, maps: null };
  try {
    if (data.type === "photo") photos.set(data.id, readPhoto(data.bitmap));
    else made = await render(data);
  } catch (error) {
    console.error("Texture worker", error);
  }
  // Always answer a render. The page waits for it before it sends the next one.
  if (data.type === "render") {
    const sent = [made.bitmap, ...Object.values(made.maps ?? {})].filter((b) => b !== null);
    scope.postMessage({ id: data.id, ...made, ms: performance.now() - start }, sent);
  }
};
