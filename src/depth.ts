import * as ort from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { resample, type Depth, type Wrap } from "./core/relief";

// More threads need headers that a plain static host does not send.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm };

/** The model reads in blocks of 14 pixels. More of them take much longer and show hardly more. */
const STEP = 14;
const PIXELS = 270_000;
const MEAN = [0.485, 0.456, 0.406];
const SPREAD = [0.229, 0.224, 0.225];

let session: Promise<ort.InferenceSession> | null = null;

export function loadModel(bytes: ArrayBuffer): void {
  session = ort.InferenceSession.create(new Uint8Array(bytes));
  // Reported by the render that needs it.
  session.catch(() => undefined);
}

/** Runs Depth Anything V2 on a texture. */
export async function seeDepth(picture: ImageBitmap, wrap: Wrap): Promise<Depth> {
  if (!session) throw new Error("The depth model did not arrive.");
  const { width, height } = picture;
  // With its own repeats around it the texture has no border to guess at, so opposite sides agree.
  const mx = wrap.x ? width * 0.3 : 0;
  const my = wrap.y ? height * 0.3 : 0;
  const [fullW, fullH] = [width + mx * 2, height + my * 2];
  const k = Math.sqrt(PIXELS / (fullW * fullH));
  const [w, h] = [fullW, fullH].map((v) => Math.max(STEP, Math.round((v * k) / STEP) * STEP));
  const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No canvas for the depth model.");
  ctx.imageSmoothingQuality = "high";
  ctx.scale(w / fullW, h / fullH);
  for (const y of wrap.y ? [-1, 0, 1] : [0]) {
    for (const x of wrap.x ? [-1, 0, 1] : [0]) ctx.drawImage(picture, mx + x * width, my + y * height);
  }
  const { data } = ctx.getImageData(0, 0, w, h);
  const input = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) input[c * w * h + i] = (data[i * 4 + c] / 255 - MEAN[c]) / SPREAD[c];
  }
  const model = await session;
  const result = await model.run({ [model.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, h, w]) });
  const seen = { w, h, data: result[model.outputNames[0]].data as Float32Array };
  const [sx, sy] = [w / fullW, h / fullH];
  const box = { x: mx * sx, y: my * sy, w: width * sx, h: height * sy };
  return resample(seen, box, Math.max(1, Math.round(box.w)), Math.max(1, Math.round(box.h)));
}
