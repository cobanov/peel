import { store } from "../doc";
import { onRender, surface } from "../engine";
import { layout } from "../layout";
import { choice, h } from "../ui";

/** The active texture laid out side by side, which is where a bad seam shows first. */
export function createPreview(host: HTMLElement): void {
  let tiles = 3;
  const canvas = h("canvas", { "aria-label": "The texture repeated side by side" });
  const empty = h("p", { class: "quiet" }, "Select a texture to see it repeat.");
  host.append(h("div", { class: "body" }, canvas, empty));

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
    if (!r || !s || !canvas.clientWidth) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const ctx = canvas.getContext("2d");
    const pattern = ctx?.createPattern(s.canvas, "repeat");
    if (!ctx || !pattern) return;
    // Fill the frame with at least this many tiles, one of them always centred.
    const k = Math.min(canvas.width / (r.w * tiles), canvas.height / (r.h * tiles));
    pattern.setTransform(
      new DOMMatrix()
        .translate(canvas.width / 2 - (r.w * k) / 2, canvas.height / 2 - (r.h * k) / 2)
        .scale((r.w * k) / s.canvas.width, (r.h * k) / s.canvas.height),
    );
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = pattern;
    if (tiles === 1) {
      const [w, tall] = [r.w * k, r.h * k];
      ctx.fillRect((canvas.width - w) / 2, (canvas.height - tall) / 2, w, tall);
    } else ctx.fillRect(0, 0, canvas.width, canvas.height);
  };
  store.on(draw);
  onRender((id) => {
    if (id === store.active?.id) draw();
  });
  new ResizeObserver(draw).observe(host);
  draw();
}
