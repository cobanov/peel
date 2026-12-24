import type { Shape } from "./core/geometry";
import { buildMips, toRgba, type Rgba } from "./core/image";
import { renderRip, type Seam } from "./core/render";

export type ToWorker =
  | { type: "photo"; id: string; bitmap: ImageBitmap }
  | { type: "forget"; id: string }
  | { type: "render"; id: string; photo: string; shape: Shape; w: number; h: number; seam: Seam };

/** `bitmap` is null when the texture could not be made. */
export type FromWorker = { id: string; bitmap: ImageBitmap | null; ms: number };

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

async function render(job: Extract<ToWorker, { type: "render" }>): Promise<ImageBitmap> {
  const mips = photos.get(job.photo);
  if (!mips) throw new Error("The photo did not arrive.");
  const out = toRgba(renderRip(mips, job.shape, job.w, job.h, job.seam));
  return createImageBitmap(new ImageData(out.data as Uint8ClampedArray<ArrayBuffer>, out.w, out.h));
}

scope.onmessage = async ({ data }) => {
  if (data.type === "forget") {
    photos.delete(data.id);
    return;
  }
  const start = performance.now();
  let bitmap: ImageBitmap | null = null;
  try {
    if (data.type === "photo") photos.set(data.id, readPhoto(data.bitmap));
    else bitmap = await render(data);
  } catch (error) {
    console.error("Texture worker", error);
  }
  // Always answer a render. The page waits for it before it sends the next one.
  if (data.type === "render") {
    scope.postMessage({ id: data.id, bitmap, ms: performance.now() - start }, bitmap ? [bitmap] : []);
  }
};
