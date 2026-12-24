import type { Shape } from "./core/geometry";
import { buildMips, toRgba, type Rgba, type Tex } from "./core/image";
import { reliefMaps, type Relief } from "./core/relief";
import { renderRip, type Seam } from "./core/render";

export type ToWorker =
  | { type: "photo"; id: string; bitmap: ImageBitmap }
  | { type: "forget"; id: string }
  | { type: "render"; id: string; photo: string; shape: Shape; w: number; h: number; seam: Seam; relief: Relief };

export type MapName = "normal" | "orm" | "height";

/** `bitmap` is null when the texture could not be made, `maps` when it has no relief. */
export type FromWorker = {
  id: string;
  bitmap: ImageBitmap | null;
  maps: Record<MapName, ImageBitmap> | null;
  ms: number;
};

const photos = new Map<string, Rgba[]>();
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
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

function cut({ photo, shape, w, h, seam }: Job): Tex {
  const key = JSON.stringify([photo, shape, w, h, seam]);
  const known = recent.find((r) => r.key === key);
  if (known) return known.tex;
  const mips = photos.get(photo);
  if (!mips) throw new Error("The photo did not arrive.");
  const tex = renderRip(mips, shape, w, h, seam);
  if (w * h <= KEEP_PIXELS) recent = [{ key, tex }, ...recent].slice(0, 2);
  return tex;
}

async function render(job: Job): Promise<Pick<FromWorker, "bitmap" | "maps">> {
  const tex = cut(job);
  const bitmap = await picture(toRgba(tex));
  if (!job.relief.on) return { bitmap, maps: null };
  const repeats = job.seam.mode !== "off";
  const maps = reliefMaps(tex, job.relief, { x: repeats && job.seam.axis !== "y", y: repeats && job.seam.axis !== "x" });
  const [normal, orm, height] = await Promise.all([picture(maps.normal), picture(maps.orm), picture(maps.height)]);
  return { bitmap, maps: { normal, orm, height } };
}

scope.onmessage = async ({ data }) => {
  if (data.type === "forget") {
    photos.delete(data.id);
    recent = [];
    return;
  }
  const start = performance.now();
  let made: Pick<FromWorker, "bitmap" | "maps"> = { bitmap: null, maps: null };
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
