import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { Download, FolderOpen, ImageMinus, ImagePlus, LayoutGrid, Magnet, RotateCw, Scan, Sun } from "lucide";
import { store, type ModelKind } from "./doc";
import { settled } from "./engine";
import {
  addModel,
  addPhoto,
  autosave,
  download,
  exportAtlas,
  exportTextures,
  openProject,
  packProject,
  restoreSession,
  claimSession,
} from "./io";
import { DOCKS, layout, VIEWS } from "./layout";
import { createMenuBar, openMenu, type Item } from "./menu";
import { createOptions, createToolStrip, type Views } from "./options";
import { TOOLS, tools } from "./tools";
import { ask, attempt, h, iconButton, toast } from "./ui";
import { AtlasView, sheet } from "./views/atlas";
import { PhotoView } from "./views/photo";
import { createPreview } from "./views/preview";
import { createProperties } from "./views/properties";
import { createTextures, TEXTURE_DRAG } from "./views/textures";
import { isTyping } from "./viewport";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const stage = (id: string) => $(id).querySelector(".stage") as HTMLElement;
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl+";
const shift = mac ? "⇧" : "Shift+";

const views: Views = { photo: new PhotoView(stage("photo")), atlas: new AtlasView(stage("atlas")), model: null };
const { photo, atlas } = views;

// Files

function pick(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, multiple });
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.click();
  });
}

async function openFiles(files: File[]): Promise<void> {
  // The last session replaces the document when it arrives, so nothing may be added before that.
  await restored;
  for (const file of files) {
    await attempt(async () => {
      if (/\.peel$/i.test(file.name)) {
        const busy = store.doc.photos.length > 0;
        if (!busy || (await ask(`Open ${file.name}? It replaces what you have now.`, "Open project"))) await openProject(file);
      } else if (/\.(glb|gltf|obj|fbx)$/i.test(file.name)) await addModel(file, file.name);
      else await addPhoto(file, file.name);
    });
  }
}

const openPhotos = async () => openFiles(await pick("image/*", true));
const openModel = async () => openFiles(await pick(".glb,.gltf,.obj,.fbx"));
const openSaved = async () => openFiles(await pick(".peel"));
const save = () => attempt(async () => download(await packProject(), "project.peel"));
const exportSelected = () => attempt(() => exportTextures(store.selection));
const exportAll = () => attempt(() => exportTextures(store.doc.rips.map((r) => r.id)));
const turnLight = () => views.model?.turnLight();
const exportSheet = () => attempt(exportAtlas);
const exportModel = () =>
  attempt(async () => {
    await settled();
    if (views.model) download(await views.model.exportGlb(), "model.glb");
  });

const sample = (name: string) =>
  attempt(async () => {
    await restored;
    const res = await fetch(`./${name}`);
    if (!res.ok) throw new Error("The sample photo could not be loaded.");
    await addPhoto(await res.blob(), name);
  });

/** The photo being worked on: the one the active texture came from, or the latest. */
const currentPhoto = () => store.photo(store.active?.photo ?? "") ?? store.doc.photos.at(-1);
const removePhoto = () => {
  const p = currentPhoto();
  if (p) store.removePhoto(p.id);
};

const setModel = (kind: ModelKind) => {
  store.doc.model = { kind, finishes: {} };
  store.commit();
};
const toggleSnap = () => {
  store.doc.settings.snap = !store.doc.settings.snap;
  store.commit();
};
const setSeam = (mode: "off" | "stitch" | "stamp") => {
  for (const r of store.selected) r.seam.mode = mode;
  store.commit();
};
const selectAll = () => store.select(store.doc.rips.map((r) => r.id));
const fitView = () => {
  if (layout.active === "photo") photo.fit();
  else if (layout.active === "atlas") atlas.fit();
  else views.model?.frame();
};
const zoomBy = (k: number) => {
  if (layout.active === "model") views.model?.zoom(k);
  else views[layout.active].view.zoom(k);
};

// Menus

const SHAPES: [ModelKind, string][] = [
  ["house", "House"],
  ["box", "Box"],
  ["cylinder", "Cylinder"],
  ["sphere", "Sphere"],
  ["plane", "Plane"],
];

const menus: [string, () => Item[]][] = [
  [
    "File",
    () => [
      { label: "Open photos…", keys: `${mod}O`, run: openPhotos },
      { label: "Open model…", run: openModel },
      { label: "Open project…", run: openSaved },
      { label: "Save project", keys: `${mod}S`, run: save, disabled: !store.doc.photos.length },
      "-",
      { label: "Sample photo: brick wall", run: () => sample("sample-wall.jpg") },
      { label: "Sample photo: old facade", run: () => sample("sample-facade.jpg") },
      "-",
      { label: "Export selected textures", keys: `${mod}E`, run: exportSelected, disabled: !store.selection.length },
      { label: "Export all textures", run: exportAll, disabled: !store.doc.rips.length },
      { label: "Export atlas", run: exportSheet, disabled: !store.doc.rips.length },
      { label: "Export model", run: exportModel, disabled: !views.model },
    ],
  ],
  [
    "Edit",
    () => [
      { label: "Undo", keys: `${mod}Z`, run: () => store.undo(), disabled: !store.canUndo },
      { label: "Redo", keys: `${shift}${mod}Z`, run: () => store.redo(), disabled: !store.canRedo },
      "-",
      { label: "Duplicate", keys: `${mod}J`, run: () => store.duplicate(), disabled: !store.active },
      { label: "Delete", keys: mac ? "⌫" : "Del", run: () => store.removeSelected(), disabled: !store.active },
      "-",
      { label: "Select all", keys: `${mod}A`, run: selectAll, disabled: !store.doc.rips.length },
      { label: "Deselect", keys: "Esc", run: () => store.select([]), disabled: !store.active },
      "-",
      { label: "Remove photo", run: removePhoto, disabled: !store.doc.photos.length },
    ],
  ],
  [
    "Texture",
    () => {
      const r = store.active;
      return [
        { label: "No seam treatment", run: () => setSeam("off"), disabled: !r, checked: r?.seam.mode === "off" },
        { label: "Stitch seams", run: () => setSeam("stitch"), disabled: !r, checked: r?.seam.mode === "stitch" },
        { label: "Stamp seams", run: () => setSeam("stamp"), disabled: !r, checked: r?.seam.mode === "stamp" },
        "-",
        { label: "Add points to every edge", run: () => photo.subdivide(), disabled: !r },
        { label: "Straighten edges", run: () => photo.straighten(), disabled: !r?.shape.edges.some((e) => e.length) },
        "-",
        { label: "Turn a quarter on the atlas", keys: "R", run: () => atlas.rotate(), disabled: !r },
        { label: "Pack atlas", keys: "P", run: () => atlas.pack(), disabled: !store.doc.rips.length },
      ];
    },
  ],
  [
    "Model",
    () => [
      ...SHAPES.map(([kind, label]) => ({
        label,
        run: () => setModel(kind),
        checked: store.doc.model.kind === kind,
      })),
      "-" as const,
      { label: "Open model…", run: openModel },
      {
        label: "Clear every surface",
        run: () => {
          store.doc.model.finishes = {};
          store.commit();
        },
        disabled: !Object.keys(store.doc.model.finishes).length,
      },
    ],
  ],
  [
    "View",
    () => [
      { label: "Fit to view", keys: "F", run: fitView },
      { label: "Zoom in", keys: "+", run: () => zoomBy(1.4) },
      { label: "Zoom out", keys: "−", run: () => zoomBy(1 / 1.4) },
      "-",
      ...VIEWS.map(([v, label], i) => ({
        label: `${label} on the large stage`,
        keys: `${i + 1}`,
        run: () => layout.promote(v),
        checked: layout.main === v,
      })),
      "-" as const,
      { label: "Turn the light on the model", keys: "L", run: turnLight },
      { label: "Snap to grid", keys: "S", run: toggleSnap, checked: store.doc.settings.snap },
    ],
  ],
  [
    "Window",
    () => [
      ...VIEWS.map(([v, label]) => ({
        label,
        run: () => layout.toggle(v),
        checked: layout.shows(v),
        disabled: layout.main === v,
      })),
      "-" as const,
      ...DOCKS.map(([d, label]) => ({ label, run: () => layout.toggle(d), checked: layout.shows(d) })),
      "-" as const,
      { label: "Reset layout", run: () => layout.reset() },
    ],
  ],
  ["Help", () => [{ label: "Shortcuts", keys: "?", run: () => help.showModal() }]],
];
/** What a right click offers, on the photo, on the atlas and in the list alike. */
function textureMenu(rip: string | undefined, at: { x: number; y: number }): void {
  if (rip && !store.selection.includes(rip)) store.select([rip]);
  const many = store.selection.length > 1;
  openMenu(
    rip
      ? [
          { label: many ? `Delete ${store.selection.length} textures` : "Delete", keys: mac ? "⌫" : "Del", run: () => store.removeSelected() },
          { label: "Duplicate", keys: `${mod}J`, run: () => store.duplicate() },
          { label: "Deselect", keys: "Esc", run: () => store.select([]) },
          "-",
          { label: "Straighten edges", run: () => photo.straighten(), disabled: !store.active?.shape.edges.some((e) => e.length) },
          { label: "Export as PNG", keys: `${mod}E`, run: exportSelected },
        ]
      : [
          { label: "Select all", keys: `${mod}A`, run: selectAll, disabled: !store.doc.rips.length },
          { label: "Fit to view", keys: "F", run: fitView },
          { label: "Add photos…", keys: `${mod}O`, run: openPhotos },
        ],
    at.x,
    at.y,
  );
}
photo.view.onMenu = textureMenu;
atlas.view.onMenu = textureMenu;

$("menu").append(h("strong", {}, "Peel"), createMenuBar(menus));

// Views

const photoTitle = h("h2", {});
const photoZoom = h("small", {});
const minusPhoto = iconButton(ImageMinus, "Remove this photo", removePhoto);
layout.dressView(
  "photo",
  h("div", { class: "heading" }, photoTitle, photoZoom),
  iconButton(ImagePlus, "Add photos", openPhotos),
  minusPhoto,
  iconButton(Scan, "Fit photos to view", () => photo.fit()),
);
photo.view.onPaint = () => {
  photoZoom.textContent = store.doc.photos.length ? `${Math.round(photo.view.scale * 100)}%` : "";
};

const atlasSize = h("small", {});
const snapButton = iconButton(Magnet, "Snap to grid", toggleSnap);
const packButton = iconButton(LayoutGrid, "Pack", () => atlas.pack());
const turnButton = iconButton(RotateCw, "Turn a quarter", () => atlas.rotate());
const sheetButton = iconButton(Download, "Export atlas", exportSheet);
layout.dressView(
  "atlas",
  h("div", { class: "heading" }, h("h2", {}, "Atlas"), atlasSize),
  packButton,
  turnButton,
  snapButton,
  sheetButton,
);

const shape = h(
  "select",
  { "aria-label": "Model" },
  ...SHAPES.map(([v, text]) => h("option", { value: v }, text)),
  h("option", { value: "file", hidden: true }, "File"),
);
shape.addEventListener("change", () => {
  setModel(shape.value as ModelKind);
  // Let go of the keyboard, or Delete and the tool keys would go to this list.
  shape.blur();
});
layout.dressView(
  "model",
  h("div", { class: "heading" }, h("h2", {}, "3D"), shape),
  iconButton(FolderOpen, "Open a model", openModel),
  iconButton(Sun, "Turn the light (L)", turnLight),
  iconButton(Scan, "Fit the model to view", () => views.model?.frame()),
  iconButton(Download, "Export model", exportModel),
);

const link = (text: string, onClick: () => void) => h("button", { type: "button", class: "link", onClick }, text);
const welcome = h(
  "div",
  { class: "welcome" },
  h("h1", {}, "Drop a photo here"),
  h("p", {}, "Cut a flat, repeating texture out of any wall, floor or roof, at any angle. Photos stay on your device."),
  h("button", { type: "button", class: "primary", onClick: openPhotos }, "Choose photos"),
  h(
    "p",
    { class: "samples" },
    "Nothing at hand? Try the ",
    link("brick wall", () => sample("sample-wall.jpg")),
    " or the ",
    link("old facade", () => sample("sample-facade.jpg")),
    ".",
  ),
);
stage("photo").append(welcome);
const blank = h("p", { class: "blank" }, "Textures you cut land here.");
stage("atlas").append(blank);

createToolStrip($("tools"));
createTextures($("textures"), textureMenu);
createPreview($("preview"));
createProperties($("properties"));
const syncOptions = createOptions($("options"), views);

// Keeping the chrome in step with the document

function sync(): void {
  const { rips, photos, settings, model } = store.doc;
  const p = currentPhoto();
  photoTitle.textContent = p ? p.name : "Photo";
  photoTitle.title = p ? `${p.w} × ${p.h}` : "";
  minusPhoto.disabled = !p;
  welcome.hidden = photos.length > 0;
  blank.hidden = rips.length > 0;
  const s = sheet();
  atlasSize.textContent = rips.length ? `${s.w} × ${s.h}` : "";
  for (const b of [packButton, sheetButton]) b.disabled = !rips.length;
  turnButton.disabled = !store.selection.length;
  snapButton.setAttribute("aria-pressed", String(settings.snap));
  shape.value = model.kind;
  const file = shape.querySelector<HTMLOptionElement>("option[value=file]");
  if (file) {
    file.hidden = model.kind !== "file";
    file.textContent = model.name ?? "File";
  }
  syncOptions();
}
store.on(sync);
layout.on(syncOptions);
tools.on(() => {
  // Picking a tool means turning to the view it works in.
  if (tools.current === "paint") layout.activate("model");
  else if (["cut", "corners", "bend"].includes(tools.current)) layout.activate("photo");
  syncOptions();
});
photo.onDraft = syncOptions;

// Shortcuts

const keys: [string, [string, string][]][] = [
  ["Tools", TOOLS.map((t) => [t.key, t.label])],
  [
    "Photo",
    [
      ["Drag a corner", "Move it. Shift locks the direction"],
      [`${mac ? "⌘ " : "Ctrl+"}drag`, "Scale the outline"],
      ["Double-click an edge", "Add a bend point, or remove one"],
      ["Arrow keys", "Nudge by a pixel. Shift for ten"],
      [mac ? "⌫" : "Delete", "Delete the selected cut. Right-click works too"],
    ],
  ],
  [
    "Atlas",
    [
      ["Drag a handle", "Resize. Shift keeps proportions"],
      [`${mac ? "⌘ " : "Ctrl+"}drag a handle`, "Repeat instead of resizing"],
      ["R", "Turn a quarter"],
      ["P", "Pack"],
      ["S", "Snapping on or off"],
    ],
  ],
  [
    "3D model",
    [
      ["Click a surface", "Cover it with the selected texture"],
      ["Drag from the list", "Drop a texture on a surface"],
      ["Shift+click", "Pick up the texture that is there"],
      ["Alt+click", "Take the texture off"],
      ["L", "Turn the light"],
    ],
  ],
  [
    "Everywhere",
    [
      ["Space+drag", "Pan. The right button works too"],
      ["Wheel or pinch", "Zoom"],
      ["F", "Fit to view"],
      ["1, 2, 3", "Photo, atlas or 3D on the large stage"],
      [`${mod}J`, "Duplicate"],
      [`${mod}Z`, "Undo"],
      [`${mod}S`, "Save the project"],
      [`${mod}E`, "Export the selected textures"],
    ],
  ],
];
const help = $("help") as HTMLDialogElement;
help.append(
  h("form", { method: "dialog" }, h("h1", {}, "Shortcuts"), h("button", {}, "Close")),
  h(
    "div",
    { class: "keys" },
    ...keys.map(([group, rows]) =>
      h("section", {}, h("h2", {}, group), h("dl", {}, ...rows.flatMap(([k, d]) => [h("dt", {}, k), h("dd", {}, d)]))),
    ),
  ),
);
help.addEventListener("click", (e) => {
  if (e.target === help) help.close();
});

window.addEventListener("keydown", (e) => {
  if (isTyping(e.target) || document.querySelector("dialog[open]")) return;
  const k = e.key.toLowerCase();
  const run = (fn: () => void) => {
    e.preventDefault();
    fn();
  };
  if (e.ctrlKey || e.metaKey) {
    if (k === "z") run(() => (e.shiftKey ? store.redo() : store.undo()));
    else if (k === "y") run(() => store.redo());
    else if (k === "s") run(save);
    else if (k === "o") run(openPhotos);
    else if (k === "e") run(exportSelected);
    else if (k === "j" || k === "d") run(() => store.duplicate());
    else if (k === "a") run(selectAll);
    return;
  }
  if (e.altKey) return;
  const tool = TOOLS.find((t) => t.key.toLowerCase() === k);
  const view = VIEWS[Number(k) - 1];
  if (tool) run(() => tools.set(tool.id));
  else if (view) run(() => layout.promote(view[0]));
  else if (k === "r") run(() => atlas.rotate());
  else if (k === "p") run(() => atlas.pack());
  else if (k === "s") run(toggleSnap);
  else if (k === "l") run(turnLight);
  else if (k === "f") run(fitView);
  else if (k === "+" || k === "=") run(() => zoomBy(1.4));
  else if (k === "-") run(() => zoomBy(1 / 1.4));
  else if (k === "?") run(() => help.showModal());
  else if (k === "escape") run(() => (photo.draft?.length ? photo.restart() : store.select([])));
  else if (k === "delete" || k === "backspace") run(() => store.removeSelected());
  else if (k.startsWith("arrow") && store.selection.length && !(e.target instanceof HTMLInputElement)) {
    const step = e.shiftKey ? 10 : 1;
    const [x, y] = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k] ?? [0, 0];
    if (layout.active !== "model") run(() => views[layout.active as "photo" | "atlas"].nudge(x * step, y * step));
  }
});

// Drag, drop and paste

const model = stage("model");
const texture = (e: DragEvent) => e.dataTransfer?.types.includes(TEXTURE_DRAG);
model.addEventListener("dragover", (e) => {
  if (texture(e)) views.model?.hoverAt(e);
});
model.addEventListener("dragleave", () => views.model?.hoverAt(null));
model.addEventListener("drop", (e) => {
  const id = e.dataTransfer?.getData(TEXTURE_DRAG);
  if (!id) return;
  layout.activate("model");
  views.model?.dropAt(e, id);
});
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  document.body.classList.toggle("dropping", !texture(e));
});
window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) document.body.classList.remove("dropping");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dropping");
  void openFiles([...(e.dataTransfer?.files ?? [])]);
});
window.addEventListener("paste", (e) => {
  if (isTyping(e.target)) return;
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) void openFiles(files);
});

layout.start();
sync();

void attempt(async () => {
  const { ModelView } = await import("./views/model");
  views.model = new ModelView(model);
  views.model.onChange = syncOptions;
  syncOptions();
});

const restored = restoreSession();
void Promise.all([claimSession(), restored]).then(([mine, storage]) => {
  if (!storage) return;
  if (!mine) {
    toast("Peel is open in another tab. This one does not keep your work; use File, Save project.", true);
    return;
  }
  store.onCommit(autosave);
  if (store.canUndo) autosave();
});
