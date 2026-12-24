/**
 * Depth Anything V2 Small (Apache-2.0), fetched when somebody first asks for it. Only the model comes
 * down. Photos do not go up.
 */
const URL =
  "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx";
const BYTES = 27_258_801;
const SHA256 = "fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d";
const STORE = "peel-models";
/** Gives up when nothing arrives for this long. */
const PATIENCE_MS = 30_000;

async function genuine(bytes: ArrayBuffer): Promise<boolean> {
  if (bytes.byteLength !== BYTES) return false;
  // Browsers offer this on HTTPS and localhost only. Elsewhere the size has to do.
  if (!crypto.subtle) return true;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") === SHA256;
}

/** The model from the browser's own store, or from the network the first time. */
export async function fetchModel(progress: (share: number) => void): Promise<ArrayBuffer> {
  const store = await globalThis.caches?.open(STORE).catch(() => null);
  const kept = await store?.match(URL).catch(() => undefined);
  if (kept) {
    const bytes = await kept.arrayBuffer();
    if (await genuine(bytes)) return bytes;
    await store?.delete(URL);
  }

  const stop = new AbortController();
  let timer = setTimeout(() => stop.abort(), PATIENCE_MS);
  try {
    const response = await fetch(URL, { signal: stop.signal });
    if (!response.ok || !response.body) throw new Error(`The model server answered ${response.status}.`);
    const bytes = new Uint8Array(BYTES);
    let at = 0;
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      if (at + part.value.length > BYTES) throw new Error("The model is not the one expected.");
      bytes.set(part.value, at);
      at += part.value.length;
      progress(at / BYTES);
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), PATIENCE_MS);
    }
    if (at !== BYTES || !(await genuine(bytes.buffer))) throw new Error("The model did not arrive whole.");
    // A full disk or a private window only means that it is fetched again next time.
    await store?.put(URL, new Response(bytes)).catch(() => undefined);
    return bytes.buffer;
  } finally {
    clearTimeout(timer);
  }
}
