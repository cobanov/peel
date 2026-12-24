/** Photo and model files. They never change, so they live outside the undo history. */

export const blobs = new Map<string, Blob>();
export const bitmaps = new Map<string, ImageBitmap>();

/** Longest photo side kept. Beyond this browsers start refusing canvases. */
const MAX_SIDE = 8192;

export async function decodePhoto(blob: Blob): Promise<ImageBitmap> {
  const full = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const k = MAX_SIDE / Math.max(full.width, full.height);
  if (k >= 1) return full;
  const small = await createImageBitmap(full, {
    resizeWidth: Math.round(full.width * k),
    resizeHeight: Math.round(full.height * k),
    resizeQuality: "high",
  });
  full.close();
  return small;
}
