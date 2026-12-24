import { blur, createTex, type Tex } from "./image";

/** How far one repeat really reaches: `along` the repeat, and how much it drifts `across` it. */
export interface Period {
  along: number;
  across: number;
}

/** Brightness with the broad tones taken out, so shading does not decide the match. */
function detail(src: Tex): Tex {
  const soft = blur(src, Math.max(2, Math.min(src.w, src.h) / 14));
  const out = createTex(src.w, src.h);
  for (let i = 0; i < src.w * src.h; i++) {
    const at = (t: Tex) => t.data[i * 3] * 0.3 + t.data[i * 3 + 1] * 0.59 + t.data[i * 3 + 2] * 0.11;
    out.data[i * 3] = at(src) - at(soft);
  }
  return out;
}

/**
 * Finds the shift at which the right side of a texture best lands on its left side. Rows of brick
 * or planks are never cut perfectly level, and a few pixels of drift is enough to break every
 * course at the border. Returns the expected period unchanged when nothing matches better.
 */
export function findPeriod(src: Tex, expected: number, reach: number, drift: number): Period {
  const img = detail(src);
  const { w, h } = src;
  const score = (along: number, across: number) => {
    let sum = 0;
    let n = 0;
    const y0 = Math.max(0, -across);
    const y1 = Math.min(h, h - across);
    for (let y = y0; y < y1; y++) {
      const a = y * w;
      const b = (y + across) * w + along;
      for (let x = 0; x < w - along; x++) {
        const d = img.data[(a + x) * 3] - img.data[(b + x) * 3];
        sum += d * d;
        n++;
      }
    }
    return n ? sum / n : Infinity;
  };
  const plain = score(expected, 0);
  let best = { along: expected, across: 0 };
  let bestScore = plain;
  const longest = w - Math.max(4, Math.round((w - expected) * 0.45));
  for (let along = Math.max(8, expected - reach); along <= Math.min(longest, expected + reach); along++) {
    for (let across = -drift; across <= drift; across++) {
      // Prefer small corrections, so a chance match far away does not win.
      const far =
        ((along - expected) / Math.max(1, reach)) ** 2 + (across / Math.max(1, drift)) ** 2;
      const s = score(along, across) * (1 + 0.12 * far);
      if (s < bestScore) {
        bestScore = s;
        best = { along, across };
      }
    }
  }
  return bestScore < plain * 0.93 ? best : { along: expected, across: 0 };
}
