import { LayoutGrid } from "lucide";
import { store, type Fit } from "./doc";
import { layout } from "./layout";
import { TOOLS, tools } from "./tools";
import { choice, h, icon, number, slider, toggle, type Control } from "./ui";
import type { AtlasView } from "./views/atlas";
import type { ModelView } from "./views/model";
import type { PhotoView } from "./views/photo";

export interface Views {
  photo: PhotoView;
  atlas: AtlasView;
  /** Arrives a moment later than the rest, because it brings a 3D engine along. */
  model: ModelView | null;
}

/** The bar under the menus. It shows what the current tool and the view you are in can do. */
export function createOptions(host: HTMLElement, views: Views): () => void {
  const button = (text: string, title: string, onClick: () => void) =>
    h("button", { type: "button", title, onClick }, text);
  const set = <K extends keyof typeof store.doc.settings>(key: K, v: (typeof store.doc.settings)[K]) => {
    store.doc.settings[key] = v;
    store.commit();
  };

  const badge = h("div", { class: "badge" });
  const hint = h("p", { class: "quiet" });

  // Photo
  const bendAll = button("Add points to every edge", "One bend point between every two", () => views.photo.subdivide());
  const straight = button("Straighten", "Remove every bend point", () => views.photo.straighten());
  const photo = h("div", { class: "set" }, bendAll, straight);
  const edit = h(
    "div",
    { class: "set" },
    button("Duplicate", "Make a copy of the selected texture", () => store.duplicate()),
    button("Delete", "Delete the selected texture (Delete key)", () => store.removeSelected()),
  );

  // Atlas
  const snap = toggle("Snap", "Snap to the grid and to other textures (S)", () => store.doc.settings.snap, (v) => set("snap", v));
  const grid = number("Grid size in pixels", () => store.doc.settings.grid, (v) => set("grid", v), 1, 512);
  const padding = number("Padding in pixels", () => store.doc.settings.padding, (v) => set("padding", v), 0, 64);
  const pot = toggle(
    "Power of two",
    "Round the atlas up to 256, 512, 1024 and so on",
    () => store.doc.settings.powerOfTwo,
    (v) => set("powerOfTwo", v),
  );
  const atlas = h(
    "div",
    { class: "set" },
    button("Pack", "Arrange everything as tightly as possible (P)", () => views.atlas.pack()),
    h("i"),
    snap.el,
    h("label", { class: "inline", title: "Distance between grid lines" }, "Grid", grid.el),
    h("label", { class: "inline", title: "Empty pixels around each texture" }, "Padding", padding.el),
    pot.el,
  );

  // Model
  const scope = choice<"face" | "part">(
    "Paint",
    [
      ["face", "One surface"],
      ["part", "Whole part"],
    ],
    () => views.model?.scope ?? "face",
    (v) => {
      if (views.model) views.model.scope = v;
      scope.sync();
    },
  );
  const finish = () => views.model?.finish() ?? null;
  const fit = choice<Fit>(
    "Fit",
    [
      ["fill", "Fill"],
      ["tile", "Repeat"],
      ["uv", "Model UV"],
    ],
    () => finish()?.fit ?? "fill",
    (v) => views.model?.adjust({ fit: v }),
  );
  const scale = slider(
    "Repeats",
    "How often the texture repeats",
    () => Math.log2(finish()?.scale ?? 1),
    (v, live) => views.model?.adjust({ scale: 2 ** v }, live),
    { min: -3, max: 5, step: 0.05, show: (v) => (2 ** v).toFixed(v < 0 ? 2 : 1) },
  );
  const covered = h(
    "div",
    { class: "set" },
    h("i"),
    fit.el,
    scale.el,
    button("Turn", "Turn the texture a quarter", () => views.model?.adjust({ turn: ((finish()?.turn ?? 0) + 1) % 4 })),
    button("Clear", "Take the texture off this surface (Alt+click)", () => views.model?.clear()),
  );
  const model = h("div", { class: "set" }, scope.el, covered);

  host.append(badge, photo, atlas, model, edit, hint);

  let shown = "";
  return () => {
    const view = layout.active;
    const tool = tools.info;
    const active = store.active;
    const moving = tool.id === "hand" || tool.id === "zoom";
    // The photo tools have nothing to do elsewhere, so name what a click does there instead.
    const guest = !moving && tool.id !== "select";
    const paint = TOOLS.find((t) => t.id === "paint") ?? tool;
    const doing =
      guest && view === "atlas"
        ? { label: "Arrange atlas", icon: LayoutGrid }
        : guest && view === "model"
          ? paint
          : tool;
    if (shown !== doing.label) {
      shown = doing.label;
      badge.replaceChildren(icon(doing.icon), doing.label);
    }
    photo.hidden = view !== "photo" || !active || (tool.id !== "bend" && tool.id !== "select");
    straight.disabled = !active?.shape.edges.some((e) => e.length);
    atlas.hidden = view !== "atlas" || moving;
    edit.hidden = view === "model" || !active || moving;
    model.hidden = view !== "model" || moving;
    const on = finish();
    covered.hidden = !on;
    const live: Control[] = [snap, grid, padding, pot, scope, ...(on ? [fit, scale] : [])];
    for (const c of live) c.sync();

    const placed = views.photo.draft?.length ?? 0;
    if (moving) hint.textContent = tool.hint;
    else if (view === "atlas") {
      hint.textContent = store.doc.rips.length ? "Drag a handle to resize, with Ctrl or Cmd to repeat." : "";
    } else if (view === "model") {
      if (on) hint.textContent = "";
      else if (!store.doc.rips.length) hint.textContent = "Cut a texture from a photo first.";
      else if (tool.id === "select") hint.textContent = "Click a covered surface to adjust it.";
      else hint.textContent = active ? `Click a surface to cover it with ${active.name}.` : "Pick a texture, then click a surface.";
    } else if (tool.id === "corners" && placed) hint.textContent = `Corner ${placed + 1} of 4`;
    else if (tool.id === "bend" && !active) hint.textContent = "Select a cut first, then drag its edges.";
    else hint.textContent = tool.hint;
  };
}

/** The strip of tools down the left side. */
export function createToolStrip(host: HTMLElement): void {
  const buttons = TOOLS.map((t) => {
    const label = `${t.label} (${t.key})`;
    return h(
      "button",
      { type: "button", class: "icon", title: label, "aria-label": t.label, "data-tool": t.id, onClick: () => tools.set(t.id) },
      icon(t.icon),
    );
  });
  host.append(...buttons.flatMap((b, i) => (i === 4 || i === 5 ? [h("hr"), b] : [b])));
  const sync = () => {
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.tool === tools.current));
  };
  tools.on(sync);
  sync();
}
