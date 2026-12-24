import { store } from "../doc";
import { layerOf, onRender, surface, type Layer } from "../engine";
import { layout } from "../layout";
import { choice, h } from "../ui";

type Shown = "color" | "normal" | "rough" | "ao" | "height";
const LAYER: Record<Shown, Layer> = { color: "color", normal: "normal", rough: "orm", ao: "orm", height: "height" };

/** The active texture laid out side by side, which is where a bad seam shows first. */
export function createPreview(host: HTMLElement): void {
  let tiles = 3;
  let shown: Shown = "color";
  const canvas = h("canvas", { "aria-label": "The texture repeated side by side" });
  const empty = h("p", { class: "quiet" }, "Select a texture to see it repeat.");
  const maps = choice<Shown>(
    "Map in the preview",
    [
      ["color", "Colour"],
      ["normal", "Normal"],
      ["rough", "Rough"],
      ["ao", "AO"],
      ["height", "Height"],
    ],
    () => shown,
    (v) => {
      shown = v;
      maps.sync();
      draw();
    },
  );
  maps.sync();
  maps.el.classList.add("maps");
  host.append(h("div", { class: "body" }, maps.el, canvas, empty));

  const count = choice<string>(
    "Repeats in the preview",
    [
      ["1", "1×"],
      ["2", "2×"],
      ["3", "3×"],
      ["6", "6×"],
    ],
    () => String(tiles),
    (v) => {
      tiles = Number(v);
      count.sync();
      draw();
    },
  );
  count.sync();
  layout.dressDock("preview", h("span", {}, "Preview"), count.el);

  const draw = () => {
    const r = store.active;
    const s = r && surface(r.id);
    canvas.hidden = !s;
    empty.hidden = Boolean(s);
    maps.el.hidden = !s?.maps;
    if (!r || !s || !canvas.clientWidth) return;
    const layer = s.maps ? LAYER[shown] : "color";
    const source = layerOf(s, layer) ?? s.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const ctx = canvas.getContext("2d");
    const pattern = ctx?.createPattern(source, "repeat");
    if (!ctx || !pattern) return;
    // Fill the frame with at least this many tiles, one of them always centred.
    const k = Math.min(canvas.width / (r.w * tiles), canvas.height / (r.h * tiles));
    pattern.setTransform(
      new DOMMatrix()
        .translate(canvas.width / 2 - (r.w * k) / 2, canvas.height / 2 - (r.h * k) / 2)
        .scale((r.w * k) / source.width, (r.h * k) / source.height),
    );
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = pattern;
    if (tiles === 1) {
      const [w, tall] = [r.w * k, r.h * k];
      ctx.fillRect((canvas.width - w) / 2, (canvas.height - tall) / 2, w, tall);
    } else ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (layer !== "orm") return;
    // Two maps share one picture, so show only the channel that was asked for.
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const from = shown === "ao" ? 0 : 1;
    for (let i = 0; i < image.data.length; i += 4) image.data.fill(image.data[i + from], i, i + 3);
    ctx.putImageData(image, 0, 0);
  };
  store.on(draw);
  onRender((id) => {
    if (id === store.active?.id) draw();
  });
  new ResizeObserver(draw).observe(host);
  draw();
}
