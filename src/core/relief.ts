import { clamp, type Rgba, type Tex } from "./image";

/** How a flat photo is read as a surface with depth. */
export interface Relief {
  on: boolean;
  /** Dark parts stick out instead of light ones, as with pale mortar around dark bricks. */
  dark: boolean;
  depth: number;
  detail: number;
  rough: number;
  vary: number;
  cavity: number;
}

export const DEFAULT_RELIEF: Relief = {
  on: false,
  dark: false,
  depth: 0.5,
  detail: 0.5,
  rough: 0.8,
  vary: 0.4,
  cavity: 0.5,
};

/** Which borders meet their opposite side when the texture repeats. */
export interface Wrap {
  x: boolean;
  y: boolean;
}

export interface Maps {
  /** Towards the viewer is blue, right is red and up is green, as glTF, Blender, Godot and Unity expect. */
  normal: Rgba;
  /** Red is ambient occlusion and green is roughness, the layout glTF uses. Blue, metal, is always 0. */
  orm: Rgba;
  height: Rgba;
}

/** Running average along rows. Applied twice each way it is close to a soft round blur. */
function averageRows(src: Float32Array, w: number, h: number, r: number, wrap: boolean): Float32Array {
  const out = new Float32Array(src.length);
  const at = wrap ? (x: number) => ((x % w) + w) % w : (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x);
  const share = 1 / (r * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + at(x)];
    for (let x = 0; x < w; x++) {
      out[row + x] = sum * share;
      // Only the ends reach over the border.
      const inside = x >= r && x + r + 1 < w;
      sum += inside ? src[row + x + r + 1] - src[row + x - r] : src[row + at(x + r + 1)] - src[row + at(x - r)];
    }
  }
  return out;
}

function turn(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(src.length);
  // In small blocks, which is several times faster on large textures.
  const B = 32;
  for (let top = 0; top < h; top += B) {
    for (let left = 0; left < w; left += B) {
      for (let y = top; y < Math.min(h, top + B); y++) {
        for (let x = left; x < Math.min(w, left + B); x++) out[x * h + y] = src[y * w + x];
      }
    }
  }
  return out;
}

function soften(src: Float32Array, w: number, h: number, radius: number, wrap: Wrap): Float32Array {
  const r = Math.round(radius);
  if (r < 1) return src;
  const [rx, ry] = [Math.min(r, w >> 1), Math.min(r, h >> 1)];
  const rows = averageRows(averageRows(src, w, h, rx, wrap.x), w, h, rx, wrap.x);
  const columns = averageRows(averageRows(turn(rows, w, h), h, w, ry, wrap.y), h, w, ry, wrap.y);
  return turn(columns, h, w);
}

/**
 * Guesses height from brightness, from 0 to 1. Broad light and shadow is left out, because it comes
 * from the sun and not from the surface.
 */
export function heightOf(tex: Tex, relief: Relief, wrap: Wrap): Float32Array {
  const { w, h, data } = tex;
  const size = Math.sqrt(w * h);
  const light = new Float32Array(w * h);
  for (let i = 0; i < light.length; i++) {
    light[i] = (data[i * 3] * 0.299 + data[i * 3 + 1] * 0.587 + data[i * 3 + 2] * 0.114) / 255;
  }
  const clean = soften(light, w, h, size * 0.0015, wrap);
  const shapes = soften(light, w, h, size * 0.012, wrap);
  const broad = soften(light, w, h, size * 0.08, wrap);
  const out = new Float32Array(w * h);
  let square = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = shapes[i] - broad[i] + (clean[i] - shapes[i]) * relief.detail * 1.6;
    square += out[i] ** 2;
  }
  // Faint photos get as much relief as strong ones, but plain noise does not turn into gravel.
  const gain = 0.8 / Math.max(0.03, Math.sqrt(square / out.length));
  const sign = relief.dark ? -1 : 1;
  for (let i = 0; i < out.length; i++) out[i] = 0.5 + 0.5 * Math.tanh(out[i] * gain * sign);
  return out;
}

/** Normal, roughness, ambient occlusion and height maps for one texture. */
export function reliefMaps(tex: Tex, relief: Relief, wrap: Wrap): Maps {
  const { w, h } = tex;
  const size = Math.sqrt(w * h);
  const height = heightOf(tex, relief, wrap);
  const near = soften(height, w, h, size * 0.008, wrap);
  const far = soften(height, w, h, size * 0.03, wrap);
  const make = (): Rgba => ({ w, h, data: new Uint8ClampedArray(w * h * 4) });
  const maps: Maps = { normal: make(), orm: make(), height: make() };
  const [normal, orm, grey] = [maps.normal.data, maps.orm.data, maps.height.data];
  // Measured against the size of the texture, so it looks the same at every resolution.
  const depth = relief.depth * size * 0.06;
  const step = (i: number, n: number, around: boolean) =>
    i >= 0 && i < n ? i : around ? (i + n) % n : clamp(i, 0, n - 1);
  for (let y = 0; y < h; y++) {
    const above = step(y - 1, h, wrap.y) * w;
    const below = step(y + 1, h, wrap.y) * w;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const nx = ((height[y * w + step(x - 1, w, wrap.x)] - height[y * w + step(x + 1, w, wrap.x)]) / 2) * depth;
      const ny = ((height[below + x] - height[above + x]) / 2) * depth;
      const long = Math.sqrt(nx * nx + ny * ny + 1);
      const o = i * 4;
      normal[o] = 127.5 + (nx / long) * 127.5;
      normal[o + 1] = 127.5 + (ny / long) * 127.5;
      normal[o + 2] = 127.5 + 127.5 / long;
      // Lower than its surroundings means less light gets in.
      const sunk = Math.max(0, near[i] - height[i]) + Math.max(0, far[i] - height[i]);
      orm[o] = 255 * Math.exp(-relief.cavity * 2.4 * sunk);
      // Parts that stick out are worn smoother.
      orm[o + 1] = 255 * clamp(relief.rough + relief.vary * (0.5 - height[i]) * 0.9, 0.04, 1);
      grey[o] = grey[o + 1] = grey[o + 2] = 255 * height[i];
      normal[o + 3] = orm[o + 3] = grey[o + 3] = 255;
    }
  }
  return maps;
}

/** Turns the directions in a normal map after the picture itself was turned clockwise by quarters. */
export function turnNormals(data: Uint8ClampedArray, quarters: number): void {
  for (let q = ((quarters % 4) + 4) % 4; q > 0; q--) {
    for (let i = 0; i < data.length; i += 4) {
      const right = data[i];
      data[i] = data[i + 1];
      data[i + 1] = 255 - right;
    }
  }
}
