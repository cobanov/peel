import { h } from "./ui";

export type Item =
  | "-"
  | {
      label: string;
      keys?: string;
      run: () => void;
      disabled?: boolean;
      /** Shows a tick. Leave undefined for plain commands. */
      checked?: boolean;
    };

function rows(items: Item[], close: () => void): HTMLElement[] {
  return items.map((item) => {
    if (item === "-") return h("hr");
    const ticks = item.checked !== undefined;
    return h(
      "button",
      {
        type: "button",
        role: ticks ? "menuitemcheckbox" : "menuitem",
        "aria-checked": ticks ? String(item.checked) : undefined,
        disabled: item.disabled,
        onClick: () => {
          close();
          item.run();
        },
      },
      h("span", {}, item.label),
      item.keys && h("kbd", {}, item.keys),
    );
  });
}

const enabled = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];

/** Moves the focus with the arrow keys. Says whether it used the key. */
function steer(menu: HTMLElement, key: string): boolean {
  if (key !== "ArrowDown" && key !== "ArrowUp") return false;
  const list = enabled(menu);
  const at = list.indexOf(document.activeElement as HTMLButtonElement);
  const next = key === "ArrowDown" ? at + 1 : at < 0 ? -1 : at - 1;
  list[(next + list.length) % list.length]?.focus();
  return true;
}

/** Opens a menu at a point on screen, as a right click does. */
export function openMenu(items: Item[], x: number, y: number): void {
  document.querySelector(".context")?.remove();
  const menu = h("div", { class: "menu context", role: "menu", tabindex: "-1" });
  const away = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const close = () => {
    menu.remove();
    document.removeEventListener("pointerdown", away, true);
    window.removeEventListener("blur", close);
  };
  menu.append(...rows(items, close));
  menu.addEventListener("contextmenu", (e) => e.preventDefault());
  menu.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
    if (steer(menu, e.key) || e.key === "Escape") e.preventDefault();
  });
  document.body.append(menu);
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  menu.focus();
  document.addEventListener("pointerdown", away, true);
  window.addEventListener("blur", close);
}

/** A desktop-style menu bar: click to open, slide across to switch, arrows and Escape to steer. */
export function createMenuBar(menus: [string, () => Item[]][]): HTMLElement {
  const popup = h("div", { class: "menu", role: "menu", hidden: true });
  const bar = h("div", { class: "menubar", role: "menubar" });
  let open = -1;

  const tops = menus.map(([label], i) => {
    const b = h("button", { type: "button", role: "menuitem", "aria-haspopup": "menu", "aria-expanded": "false" }, label);
    b.addEventListener("click", (e) => (open === i ? close() : show(i, e.detail === 0)));
    b.addEventListener("pointerenter", (e) => {
      if (open >= 0 && open !== i && e.pointerType === "mouse") show(i, false);
    });
    return b;
  });
  bar.append(...tops, popup);

  function close(): void {
    if (open < 0) return;
    tops[open].setAttribute("aria-expanded", "false");
    open = -1;
    popup.hidden = true;
  }

  function show(i: number, focus: boolean): void {
    close();
    open = i;
    tops[i].setAttribute("aria-expanded", "true");
    popup.replaceChildren(...rows(menus[i][1](), close));
    popup.hidden = false;
    const room = document.documentElement.clientWidth - popup.offsetWidth - 8;
    popup.style.left = `${Math.max(4, Math.min(tops[i].offsetLeft, room - bar.offsetLeft))}px`;
    if (focus) enabled(popup)[0]?.focus();
  }

  bar.addEventListener("keydown", (e) => {
    if (open < 0) return;
    if (steer(popup, e.key)) {
      // The focus has moved.
    } else if (e.key === "ArrowRight") show((open + 1) % menus.length, true);
    else if (e.key === "ArrowLeft") show((open + menus.length - 1) % menus.length, true);
    else if (e.key === "Escape") {
      const top = tops[open];
      close();
      top.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!bar.contains(e.target as Node)) close();
  }, true);
  return bar;
}
