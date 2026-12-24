import type { Relief } from "../core/relief";
import type { Axis, Seam, SeamMode } from "../core/render";
import { store } from "../doc";
import { retryModel } from "../engine";
import { layout } from "../layout";
import { choice, h, number, slider, toggle, type Control } from "../ui";

type Numeric = "match" | "flatten" | "width" | "softness" | "follow" | "radius" | "noise" | "density" | "hardness" | "scatter" | "rotate";

const HINTS: Record<SeamMode, string> = {
  off: "The texture is used as cut, borders and all.",
  stitch: "Joins opposite sides where they differ least. Best for bricks, planks and tiles.",
  stamp: "Covers the border with matching patches. Best for plaster, rust, soil and grass.",
};

const SOURCES: Record<Relief["from"], string> = {
  light: "Light parts are high and dark parts are low. Best for bricks, stone and grass.",
  shapes: "A depth model finds what is really in front. Best for windows, doors and carvings.",
};

/** Settings of the selected texture. Changes apply to everything selected. */
export function createProperties(host: HTMLElement): void {
  const seam = <K extends keyof Seam>(key: K, value: Seam[K], live = false) => {
    for (const r of store.selected) r.seam[key] = value;
    if (live) store.touch();
    else store.commit();
  };
  const relief = <K extends keyof Relief>(key: K, value: Relief[K], live = false) => {
    for (const r of store.selected) r.relief[key] = value;
    if (live) store.touch();
    else store.commit();
  };
  const get = <K extends keyof Seam>(key: K): Seam[K] => (store.active as NonNullable<typeof store.active>).seam[key];
  const range = (label: string, title: string, key: Numeric) =>
    slider(label, title, () => get(key), (v, live) => seam(key, v, live));

  const mode = choice<SeamMode>(
    "Seams",
    [
      ["off", "Off"],
      ["stitch", "Stitch"],
      ["stamp", "Stamp"],
    ],
    () => get("mode"),
    (v) => seam("mode", v),
  );
  const hint = h("p", { class: "quiet" });
  const axis = choice<Axis>(
    "Direction",
    [
      ["xy", "Both ways"],
      ["x", "Across"],
      ["y", "Down"],
    ],
    () => get("axis"),
    (v) => seam("axis", v),
  );
  const seed = slider("Variation", "Tries a different result", () => get("seed"), (v, live) => seam("seed", v, live), {
    min: 1,
    max: 40,
    step: 1,
    show: (v) => `${v}`,
  });
  const match = range("Match colour", "Removes the colour difference between opposite sides", "match");
  const flatten = range("Even out light", "Removes broad shadows and highlights", "flatten");

  const stitch: Control[] = [
    range("Overlap", "How much of the texture is spent on the join", "width"),
    range("Softness", "From a hard cut to a wide fade", "softness"),
    range("Follow detail", "Lets the cut wander around bricks and cracks instead of running straight", "follow"),
    toggle(
      "Line up the pattern",
      "Finds where the pattern really repeats and levels it, so rows of brick or planks meet at the border",
      () => get("align"),
      (v) => seam("align", v),
    ),
    toggle(
      "Use photo around the cut",
      "Takes the overlap from outside the outline, so the repeat stays exactly as wide as you drew it",
      () => get("outside"),
      (v) => seam("outside", v),
    ),
  ];
  const stamp: Control[] = [
    range("Patch size", "Size of the copied patches", "radius"),
    range("Ragged edge", "How uneven the patch outlines are", "noise"),
    range("Density", "How many patches are used", "density"),
    range("Hardness", "From feathered to sharp patch edges", "hardness"),
    range("Scatter", "How far patches stray from the border", "scatter"),
    range("Rotate", "Turns patches at random. Leave at 0 for bricks and planks", "rotate"),
  ];

  const reliefOf = <K extends keyof Relief>(key: K): Relief[K] =>
    (store.active as NonNullable<typeof store.active>).relief[key];
  const amount = (label: string, title: string, key: "depth" | "detail" | "rough" | "vary" | "cavity") =>
    slider(label, title, () => reliefOf(key), (v, live) => relief(key, v, live));
  const raised = toggle(
    "Give it depth",
    "Makes normal, roughness, occlusion and height maps, so light catches the surface",
    () => reliefOf("on"),
    (v) => relief("on", v),
  );
  const from = choice<Relief["from"]>(
    "Read the depth from",
    [
      ["light", "Brightness"],
      ["shapes", "Shapes (AI)"],
    ],
    () => reliefOf("from"),
    (v) => {
      retryModel();
      relief("from", v);
    },
  );
  const source = h("p", { class: "quiet" });
  const out = choice<"light" | "dark">(
    "What sticks out",
    [
      ["light", "Light parts"],
      ["dark", "Dark parts"],
    ],
    () => (reliefOf("dark") ? "dark" : "light"),
    (v) => relief("dark", v === "dark"),
  );
  const bumps: Control[] = [
    amount("Depth", "How far the surface goes in and out", "depth"),
    amount("Fine detail", "From only the big shapes to every grain", "detail"),
    amount("Roughness", "From polished to matt", "rough"),
    amount("Wear", "How much smoother the parts that stick out are", "vary"),
    amount("Shaded gaps", "How much light the gaps lose", "cavity"),
  ];

  const size = (key: "w" | "h", v: number) => {
    for (const r of store.selected) {
      r[key] = v;
      r.auto = false;
    }
    store.commit();
  };
  const width = number("Width in pixels", () => store.active?.w ?? 0, (v) => size("w", v), 2, 4096);
  const height = number("Height in pixels", () => store.active?.h ?? 0, (v) => size("h", v), 2, 4096);
  const auto = toggle(
    "From photo",
    "Works out the real proportions from the perspective and keeps the photo's detail",
    () => store.active?.auto ?? true,
    (v) => {
      for (const r of store.selected) {
        r.auto = v;
        store.fitSize(r);
      }
      store.commit();
    },
  );

  const stitchBox = h("div", { class: "group" }, ...stitch.map((c) => c.el));
  const stampBox = h("div", { class: "group" }, ...stamp.map((c) => c.el));
  const bumpsBox = h("div", { class: "group" }, from.el, source, out.el, ...bumps.map((c) => c.el));
  const shared = h("div", { class: "group" }, seed.el, match.el, axis.el);
  const form = h(
    "div",
    { class: "form" },
    h("section", {}, h("h2", {}, "Seams"), mode.el, hint, stitchBox, stampBox, shared),
    h("section", {}, h("h2", {}, "Relief"), raised.el, bumpsBox),
    h("section", {}, h("h2", {}, "Light"), flatten.el),
    h(
      "section",
      {},
      h("h2", {}, "Size"),
      h("div", { class: "size" }, width.el, h("span", {}, "×"), height.el, h("span", {}, "px"), auto.el),
    ),
  );
  const empty = h("p", { class: "quiet" }, "Select a texture to change its seams, relief, light and size.");
  host.append(h("div", { class: "body" }, form, empty));
  const title = h("span", {});
  layout.dressDock("properties", title);

  const all = [mode, axis, seed, match, flatten, width, height, auto, raised, from, out, ...stitch, ...stamp, ...bumps];
  const sync = () => {
    const r = store.active;
    form.hidden = !r;
    empty.hidden = Boolean(r);
    const more = store.selection.length - 1;
    title.textContent = r ? `Properties: ${r.name}${more > 0 ? ` and ${more} more` : ""}` : "Properties";
    if (!r) return;
    stitchBox.hidden = r.seam.mode !== "stitch";
    stampBox.hidden = r.seam.mode !== "stamp";
    shared.hidden = r.seam.mode === "off";
    bumpsBox.hidden = !r.relief.on;
    hint.textContent = HINTS[r.seam.mode];
    source.textContent = SOURCES[r.relief.from];
    out.el.hidden = r.relief.from !== "light";
    for (const c of all) c.sync();
  };
  store.on(sync);
  sync();
}
