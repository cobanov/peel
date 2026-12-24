// Drives the built app in Chrome with real mouse input, from photo to exported model:
//   pnpm build && node scripts/e2e.mjs [output folder]
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { finish, gltf, hands, open } from "./browser.mjs";

const out = process.argv[2] ?? "tmp-shots";
mkdirSync(out, { recursive: true });
const page = await open();
const { rest, drag, at, row, count, save } = hands(page);
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });
const rename = async (name) => {
  await page.locator("#textures [aria-selected=true] .label").dblclick();
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await row(name).waitFor();
};
const seams = (name) => page.locator("#properties").getByRole("button", { name, exact: true }).click();

await rest();
await shot("01-empty");

// A rip drawn by hand, then pulled onto the bricks corner by corner.
await page.getByRole("button", { name: "brick wall" }).click();
await page.locator(".welcome").waitFor({ state: "hidden" });
await rest();
const wall = { w: 2400, h: 1800 };
const p = (x, y) => at(wall, x * 2, y * 2);
await drag(await p(380, 460), await p(700, 540));
const target = [[333, 446], [780, 438], [790, 548], [333, 536]];
const start = [[380, 460], [700, 460], [700, 540], [380, 540]];
for (let i = 0; i < 4; i++) await drag(await p(...start[i]), await p(...target[i]));
await rest();
await shot("02-rip");
await row("texture 1").waitFor();
await rename("brick");

await seams("Stitch");
await rest();
await shot("03-stitch");

// Mossy bricks lower down, stamped.
await page.mouse.click(...(await p(1100, 60)));
await page.keyboard.press("c");
for (const c of [[340, 592], [722, 640], [692, 852], [346, 778]]) await page.mouse.click(...(await p(...c)));
await rest();
await seams("Stitch");
await rest();
await shot("04-mossy");
await rename("mossy");

// Grass.
for (const c of [[60, 795], [215, 818], [330, 893], [40, 893]]) await page.mouse.click(...(await p(...c)));
await seams("Stamp");
await rename("grass");
await rest();

// Second photo: one bay of the facade.
await page.evaluate(async () => {
  const blob = await (await fetch("./sample-facade.jpg")).blob();
  const dt = new DataTransfer();
  dt.items.add(new File([blob], "facade.jpg", { type: "image/jpeg" }));
  window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(1200);
const both = { w: 2400 + 80 + 1800, h: 2400 };
const f = (x, y) => at(both, 2480 + x * 2, y * 2);
for (const c of [[341, 636], [578, 632], [588, 775], [334, 777]]) await page.mouse.click(...(await f(...c)));
await rest();
await rename("windows");
await page.getByRole("button", { name: "Pack", exact: true }).first().click();
await rest();
await shot("05-atlas");

const atlas = await save("File", "Export atlas");
const files = unzipSync(atlas.data);
const map = JSON.parse(new TextDecoder().decode(files["atlas.json"]));
assert.equal(map.textures.length, 4);
assert.equal(Math.log2(map.width) % 1, 0);
const png = new DataView(files["atlas.png"].buffer, files["atlas.png"].byteOffset);
assert.deepEqual([png.getUint32(16), png.getUint32(20)], [map.width, map.height]);
console.log("atlas", map.width, map.height, map.textures.map((t) => `${t.name} ${t.width}x${t.height}`).join(", "));

// 3D: one texture dropped from the list, the rest clicked on with the model on the large stage.
const spot = async (x, y) => {
  const m = await page.locator("#model .stage").boundingBox();
  return [m.x + m.width * x, m.y + m.height * y];
};
await page.locator("#model canvas").waitFor();
const pane = await page.locator("#model .stage").boundingBox();
await row("brick").dragTo(page.locator("#model .stage"), {
  targetPosition: { x: pane.width * 0.66, y: pane.height * 0.6 },
});
await rest();
await shot("06-dropped");
await page.keyboard.press("3");
await rest();
for (const [name, x, y] of [["windows", 0.36, 0.6], ["grass", 0.65, 0.7], ["mossy", 0.49, 0.38]]) {
  await row(name).click();
  await page.mouse.click(...(await spot(x, y)));
  await rest();
}
await page.mouse.move(...(await spot(0.95, 0.1)));
await shot("07-painted");
await row("brick").click();
const tex = await save("File", "Export selected textures");
writeFileSync(`${out}/brick.png`, tex.data);
await row("mossy").click();
writeFileSync(`${out}/mossy.png`, (await save("File", "Export selected textures")).data);
await row("windows").click();
writeFileSync(`${out}/windows.png`, (await save("File", "Export selected textures")).data);
const glb = await save("File", "Export model");
assert.equal(new TextDecoder().decode(glb.data.slice(0, 4)), "glTF");
const json = gltf(glb.data);
console.log("glb", glb.data.length, "bytes,", json.images?.length, "images,", json.meshes.length, "meshes");
assert.equal(json.images.length, 4);

// Undo, project round trip and autosave.
await page.keyboard.press("Delete");
assert.equal(await count(), 3);
await page.keyboard.press("ControlOrMeta+z");
assert.equal(await count(), 4);
const project = await save("File", "Save project");
assert.ok(unzipSync(project.data)["project.json"]);
await page.waitForTimeout(1200);
await page.reload();
await page.waitForTimeout(2000);
assert.equal(await count(), 4);
await shot("08-restored");

await page.keyboard.press("1");
for (const [name, width, height] of [["09-wide", 2560, 1300], ["10-tablet", 1180, 820], ["11-upright", 820, 1180], ["12-phone", 390, 844]]) {
  await page.setViewportSize({ width, height });
  await rest();
  await shot(name);
}

await finish();
