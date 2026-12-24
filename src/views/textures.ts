import { Copy, Download, Trash2 } from "lucide";
import { COLORS, store } from "../doc";
import { onRender, surface } from "../engine";
import { exportTextures } from "../io";
import { layout } from "../layout";
import { attempt, h, iconButton } from "../ui";

/** Marks a drag as one of our textures, so the model knows what is coming. */
export const TEXTURE_DRAG = "application/x-peel-texture";

const SEAMS = { off: "", stitch: "Stitch", stamp: "Stamp" };

/** The list of textures, like a layers panel: click to select, double-click to rename. */
export function createTextures(host: HTMLElement, onMenu: (rip: string, at: { x: number; y: number }) => void): void {
  const list = h("div", { class: "list", role: "listbox", "aria-label": "Textures", "aria-multiselectable": "true" });
  const empty = h("p", { class: "quiet" }, "Textures you cut from a photo are listed here.");
  host.append(h("div", { class: "body" }, list, empty));

  const copy = iconButton(Copy, "Duplicate", () => store.duplicate());
  const save = iconButton(Download, "Export the selected textures as PNG", () =>
    attempt(() => exportTextures(store.selection)),
  );
  const remove = iconButton(Trash2, "Delete", () => store.removeSelected());
  const title = h("span", {}, "Textures");
  layout.dressDock("textures", title, copy, save, remove);

  const thumbs = new Map<string, HTMLCanvasElement>();
  const paint = (id: string) => {
    const c = thumbs.get(id);
    const s = surface(id);
    const ctx = c?.getContext("2d");
    if (!c || !s || !ctx) return;
    const side = Math.min(s.canvas.width, s.canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(s.canvas, 0, 0, side, side, 0, 0, c.width, c.height);
  };
  onRender(paint);

  const rename = (id: string, label: HTMLElement) => {
    const rip = store.rip(id);
    if (!rip) return;
    const input = h("input", { class: "rename", "aria-label": "Texture name", spellcheck: "false" });
    input.value = rip.name;
    let kept = true;
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") kept = false;
      if (e.key === "Enter" || e.key === "Escape") input.blur();
    });
    input.addEventListener("blur", () => {
      if (kept && input.value.trim()) rip.name = input.value.trim();
      label.textContent = rip.name;
      input.replaceWith(label);
      store.commit();
    });
    label.replaceWith(input);
    input.focus();
    input.select();
  };

  let shown = "";
  const sync = () => {
    const { rips } = store.doc;
    title.textContent = rips.length ? `Textures (${rips.length})` : "Textures";
    for (const b of [copy, save, remove]) b.disabled = !store.selection.length;
    empty.hidden = rips.length > 0;
    const now = JSON.stringify([rips.map((r) => [r.id, r.name, r.color, r.w, r.h, r.seam.mode]), store.selection]);
    if (now === shown || list.querySelector(".rename")) return;
    shown = now;
    thumbs.clear();
    list.replaceChildren(
      ...rips.map((r) => {
        const thumb = h("canvas", { width: 64, height: 64 });
        thumbs.set(r.id, thumb);
        const label = h("span", { class: "label" }, r.name);
        const row = h(
          "div",
          {
            role: "option",
            tabindex: "0",
            draggable: "true",
            title: "Drag onto the model, or double-click to rename",
            "aria-selected": String(store.selection.includes(r.id)),
          },
          thumb,
          label,
          h("small", {}, `${r.w} × ${r.h}`, SEAMS[r.seam.mode] && h("em", {}, SEAMS[r.seam.mode])),
        );
        row.style.setProperty("--tag", COLORS[r.color]);
        row.addEventListener("click", (e) => {
          // The second click of a double-click is about to rename; keep the row it lands on.
          if (e.detail > 1) return;
          if (e.shiftKey || e.ctrlKey || e.metaKey) store.toggle(r.id);
          else store.select([r.id]);
        });
        row.addEventListener("keydown", (e) => {
          if (e.target !== row || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          e.stopPropagation();
          store.select([r.id]);
        });
        row.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          onMenu(r.id, { x: e.clientX, y: e.clientY });
        });
        row.addEventListener("dragstart", (e) => {
          e.dataTransfer?.setData(TEXTURE_DRAG, r.id);
          e.dataTransfer?.setDragImage(thumb, 16, 16);
        });
        return row;
      }),
    );
    for (const r of rips) paint(r.id);
  };
  list.addEventListener("dblclick", (e) => {
    const row = (e.target as Element).closest<HTMLElement>("[role=option]");
    const label = row?.querySelector<HTMLElement>(".label");
    const rip = row && store.doc.rips[[...list.children].indexOf(row)];
    if (rip && label) rename(rip.id, label);
  });
  store.on(sync);
  sync();
}
