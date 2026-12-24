/** Small helpers for building controls that follow the document. */

import { createElement, type IconNode } from "lucide";

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") && typeof v === "function") {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  el.append(...children.filter((c): c is Node | string => Boolean(c)));
  return el;
}

export function icon(node: IconNode): SVGElement {
  return createElement(node, { width: 16, height: 16, "stroke-width": 1.75, "aria-hidden": "true" });
}

export function iconButton(node: IconNode, label: string, onClick: () => void): HTMLButtonElement {
  return h("button", { type: "button", class: "icon", title: label, "aria-label": label, onClick }, icon(node));
}

export interface Control {
  el: HTMLElement;
  sync(): void;
}

export function slider(
  label: string,
  title: string,
  get: () => number,
  set: (v: number, live: boolean) => void,
  { min = 0, max = 1, step = 0.01, show = (v: number) => `${Math.round(v * 100)}` } = {},
): Control {
  const input = h("input", { type: "range", min, max, step });
  const value = h("output");
  const paint = (v: number) => {
    input.style.setProperty("--at", `${((v - min) / (max - min)) * 100}%`);
    value.textContent = show(v);
  };
  input.addEventListener("input", () => {
    paint(input.valueAsNumber);
    set(input.valueAsNumber, true);
  });
  input.addEventListener("change", () => set(input.valueAsNumber, false));
  return {
    el: h("label", { class: "slider", title }, h("span", {}, label), input, value),
    sync() {
      input.value = String(get());
      paint(get());
    },
  };
}

export function choice<T extends string>(
  label: string,
  options: readonly (readonly [T, string])[],
  get: () => T,
  set: (v: T) => void,
): Control {
  const buttons = options.map(([v, text]) =>
    h("button", { type: "button", "data-value": v, onClick: () => set(v) }, text),
  );
  return {
    el: h("div", { class: "choice", role: "group", "aria-label": label }, ...buttons),
    sync() {
      for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.value === get()));
    },
  };
}

export function toggle(label: string, title: string, get: () => boolean, set: (v: boolean) => void): Control {
  const input = h("input", { type: "checkbox" });
  input.addEventListener("change", () => set(input.checked));
  return {
    el: h("label", { class: "toggle", title }, input, h("span", {}, label)),
    sync() {
      input.checked = get();
    },
  };
}

export function number(label: string, get: () => number, set: (v: number) => void, min: number, max: number): Control {
  const input = h("input", { type: "number", min, max, "aria-label": label, inputmode: "numeric" });
  const apply = () => {
    const v = Math.round(input.valueAsNumber);
    if (Number.isFinite(v)) set(Math.min(max, Math.max(min, v)));
    input.value = String(get());
  };
  input.addEventListener("change", apply);
  // Enter and Escape hand the keyboard back, so shortcuts such as Delete work again.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") input.value = String(get());
    if (e.key === "Enter" || e.key === "Escape") input.blur();
  });
  return {
    el: input,
    sync() {
      if (document.activeElement !== input) input.value = String(get());
    },
  };
}

let toastTimer = 0;

export function toast(message: string, problem = false): void {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("problem", problem);
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("on"), problem ? 6000 : 2600);
}

/** Asks before something that cannot be undone. The browser's own box would use the browser's language. */
export function ask(message: string, yes: string): Promise<boolean> {
  const box = h(
    "dialog",
    { class: "ask" },
    h("p", {}, message),
    h("form", { method: "dialog" }, h("button", {}, "Cancel"), h("button", { class: "primary", value: "yes" }, yes)),
  );
  document.body.append(box);
  box.showModal();
  return new Promise((resolve) =>
    box.addEventListener("close", () => {
      box.remove();
      resolve(box.returnValue === "yes");
    }),
  );
}

/** Runs something that can fail and tells the person instead of the console. */
export async function attempt(work: () => Promise<unknown> | unknown): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(error);
    toast(error instanceof Error ? error.message : String(error), true);
  }
}
