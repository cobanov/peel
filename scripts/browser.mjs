// Shared by the browser checks: starts the built app and Chrome, and knows its way around the page.
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { preview } from "vite";

/** Serves `dist` unless URL points somewhere else. Run `pnpm build` first. */
const server = process.env.URL ? null : await preview({ preview: { host: "127.0.0.1", port: 5299 }, logLevel: "error" });
export const url = process.env.URL ?? server.resolvedUrls.local[0];

const mac = process.platform === "darwin";
export const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: mac ? ["--use-angle=metal", "--enable-gpu"] : ["--enable-unsafe-swiftshader"],
});

/** Errors from every page opened here. */
export const problems = [];

export async function open(context) {
  context ??= await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`page: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  await page.goto(url);
  // Hidden already when the last session is back, so do not wait to see it.
  await page.getByText("Drop a photo here").waitFor({ state: "attached" });
  return page;
}

export async function finish() {
  console.log(problems.length ? `PROBLEMS\n${problems.join("\n")}` : "no page errors");
  await browser.close();
  await server?.close();
  process.exit(problems.length ? 1 : 0);
}

/** What a person does on a page. */
export function hands(page) {
  // Shared CI machines draw without a graphics card and are several times slower.
  const rest = (ms = 500) => page.waitForTimeout(process.env.CI ? ms * 3 : ms);
  const menu = async (top, item) => {
    await page.getByRole("menuitem", { name: top, exact: true }).click();
    await page.locator(".menu button", { hasText: item }).first().click();
  };
  const read = async (d) => ({ name: d.suggestedFilename(), data: new Uint8Array(readFileSync(await d.path())) });
  return {
    rest,
    menu,
    async drag(a, b) {
      await page.mouse.move(...a);
      await page.mouse.down();
      await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
      await page.mouse.move(...b, { steps: 6 });
      await page.mouse.up();
    },
    /** Screen position of a photo pixel, from how the app fits photos into the pane. */
    async at(total, x, y) {
      const box = await page.locator("#photo .stage").boundingBox();
      const k = Math.min(4, (box.width - 48) / total.w, (box.height - 48) / total.h);
      return [box.x + box.width / 2 + (x - total.w / 2) * k, box.y + box.height / 2 + (y - total.h / 2) * k];
    },
    /** The row of a texture in the list on the right. */
    row: (name) => page.locator("#textures [role=option]", { hasText: name }),
    count: () => page.locator("#textures [role=option]").count(),
    /** Waits until the list has this many textures, however slow the machine. */
    listed: (n) =>
      page.waitForFunction((n) => document.querySelectorAll("#textures [role=option]").length === n, n, { timeout: 20000 }),
    async sample(name) {
      await page.getByRole("button", { name }).click();
      await page.locator(".welcome").waitFor({ state: "hidden" });
      await rest();
    },
    async save(top, item) {
      const [d] = await Promise.all([page.waitForEvent("download"), menu(top, item)]);
      return read(d);
    },
    async upload(item, file) {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), menu("File", item)]);
      await chooser.setFiles(file);
      await rest(900);
    },
    toast: () => page.locator("#toast.on").textContent({ timeout: 20000 }),
  };
}

/** The JSON part of a GLB file. */
export function gltf(data) {
  const size = new DataView(data.buffer, data.byteOffset).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(data.slice(20, 20 + size)));
}
