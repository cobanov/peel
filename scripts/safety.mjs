// Situations that used to lose work, hang the app or write broken files:
//   pnpm build && node scripts/safety.mjs
// With MODEL=path/to/model_quantized.onnx the depth model is tried too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { browser, finish, gltf, hands, open, problems } from "./browser.mjs";

const facade = { w: 1800, h: 2400 };
/** A page with the sample facade open, and `cut` to draw on it. */
async function start(context) {
  const page = await open(context);
  const h = hands(page);
  await h.sample("old facade");
  const p = (x, y) => h.at(facade, x * 2, y * 2);
  const cut = async (a, b) => {
    await page.keyboard.press("m");
    await h.drag(await p(...a), await p(...b));
    await h.rest(300);
  };
  return { page, ...h, p, cut };
}
const check = async (name, run) => {
  await run();
  console.log("ok  ", name);
};
/** Reads or replaces what autosave wrote. */
const saved = (page, work) =>
  page.evaluate(async (body) => {
    const db = await new Promise((r) => {
      const q = indexedDB.open("peel", 1);
      q.onsuccess = () => r(q.result);
    });
    const box = db.transaction("session", "readwrite").objectStore("session");
    const text = await new Promise((r) => {
      const q = box.get("doc");
      q.onsuccess = () => r(q.result);
    });
    const doc = JSON.parse(text);
    if (body) await new Promise((r) => (box.put(new Blob(["broken"]), doc.photos[body.photo].id).onsuccess = r));
    db.close();
    return { photos: doc.photos.map((x) => x.name), rips: doc.rips.length };
  }, work);

await check("double clicks with the corner tool do not stop rendering", async () => {
  const { page, p, cut, count, save } = await start();
  await page.keyboard.press("c");
  await page.mouse.dblclick(...(await p(341, 634)));
  await page.mouse.dblclick(...(await p(580, 776)));
  assert.equal(await count(), 0);
  await cut([100, 650], [250, 780]);
  assert.equal((await save("File", "Export selected textures")).name, "texture-1.png");
});

await check("corners dragged onto each other still export", async () => {
  const { p, cut, drag, save } = await start();
  await cut([341, 634], [580, 776]);
  await drag(await p(580, 634), await p(341, 634));
  await drag(await p(580, 776), await p(341, 776));
  assert.ok((await save("File", "Export selected textures")).data.length > 60);
});

await check("an atlas with overlapping textures is not exported", async () => {
  const { page, p, cut, drag, row, menu, save, toast } = await start();
  await cut([341, 634], [420, 700]);
  await cut([100, 650], [250, 780]);
  await row("texture 1").click();
  await drag(await p(420, 700), await p(580, 776));
  await menu("File", "Export atlas");
  assert.match(await toast(), /texture 1 and texture 2 overlap/);
  await page.keyboard.press("p");
  assert.equal((await save("File", "Export atlas")).name, "atlas.zip");
});

await check("opening a project asks before it replaces your work", async () => {
  const { page, cut, count, save, upload, rest } = await start();
  await cut([341, 634], [580, 776]);
  const file = { name: "one.peel", mimeType: "application/zip", buffer: Buffer.from((await save("File", "Save project")).data) };
  await cut([100, 650], [250, 780]);
  await upload("Open project", file);
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await count(), 2);
  await upload("Open project", file);
  await page.getByRole("button", { name: "Cancel" }).click();
  await rest();
  assert.equal(await count(), 2);
  await upload("Open project", file);
  await page.locator("dialog").getByRole("button", { name: "Open project" }).click();
  await rest(900);
  assert.equal(await count(), 1);
});

const pngSize = (data) => {
  const view = new DataView(data.buffer, data.byteOffset);
  return [view.getUint32(16), view.getUint32(20)];
};

await check("relief reaches every export", async () => {
  const { page, cut, save, rest } = await start();
  await cut([341, 634], [580, 776]);
  await cut([100, 650], [250, 780]);
  await page.getByText("Give it depth").click();
  await rest();
  const maps = (name) => ["ao", "height", "normal", "roughness"].map((m) => `${name}_${m}.png`);
  const one = await save("File", "Export selected textures");
  assert.equal(one.name, "texture-2.zip");
  const files = unzipSync(one.data);
  assert.deepEqual(Object.keys(files).sort(), ["texture-2.png", ...maps("texture-2")].sort());
  for (const f of Object.values(files)) assert.deepEqual(pngSize(f), pngSize(files["texture-2.png"]));

  const atlas = unzipSync((await save("File", "Export atlas")).data);
  assert.deepEqual(Object.keys(atlas).sort(), ["atlas.json", "atlas.png", ...maps("atlas")].sort());
  assert.deepEqual(pngSize(atlas["atlas_normal.png"]), pngSize(atlas["atlas.png"]));

  const m = await page.locator("#model .stage").boundingBox();
  await page.locator("#textures [role=option]", { hasText: "texture 2" }).dragTo(page.locator("#model .stage"), {
    targetPosition: { x: m.width * 0.66, y: m.height * 0.6 },
  });
  await rest();
  const { materials, textures } = gltf((await save("File", "Export model")).data);
  const painted = materials.find((x) => x.name === "texture 2");
  assert.ok(painted.normalTexture);
  const { metallicRoughnessTexture: rough } = painted.pbrMetallicRoughness;
  // Occlusion and roughness share one picture, so the file carries three and not four.
  assert.equal(textures[rough.index].source, textures[painted.occlusionTexture.index].source);
});

await check("a project from before relief opens the way it was left", async () => {
  const { page, cut, save, upload, listed } = await start();
  await cut([341, 634], [580, 776]);
  const files = unzipSync((await save("File", "Save project")).data);
  const project = JSON.parse(strFromU8(files["project.json"]));
  for (const r of project.doc.rips) delete r.relief;
  files["project.json"] = strToU8(JSON.stringify(project));
  await page.locator("#textures [role=option]").click();
  await page.keyboard.press("Delete");
  await upload("Open project", { name: "old.peel", mimeType: "application/zip", buffer: Buffer.from(zipSync(files)) });
  await page.locator("dialog").getByRole("button", { name: "Open project" }).click();
  await listed(1);
  await page.locator("#textures [role=option]").click();
  assert.equal(await page.getByLabel("Give it depth").isChecked(), false);
  assert.equal((await save("File", "Export selected textures")).name, "texture-1.png");
});

/** Turns relief on and asks for the depth model, which the test answers itself. */
async function shapes(answer) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  await context.route("https://huggingface.co/**", answer);
  const s = await start(context);
  await s.cut([341, 634], [580, 776]);
  await s.page.getByLabel("Give it depth").click();
  await s.page.getByRole("button", { name: "Shapes (AI)" }).click();
  return s;
}

await check("relief still works when the depth model cannot be downloaded", async () => {
  const { page, save } = await shapes((route) => route.abort());
  await page.locator("#toast.on", { hasText: "could not be downloaded" }).waitFor();
  const files = unzipSync((await save("File", "Export selected textures")).data);
  assert.equal(Object.keys(files).length, 5);
});

if (process.env.MODEL) {
  await check("an export waits for the depth model, and is not the brightness one", async () => {
    const body = readFileSync(process.env.MODEL);
    const { page, save, rest } = await shapes(async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill({ body, headers: { "access-control-allow-origin": "*" } });
    });
    const height = async () => Buffer.from(unzipSync((await save("File", "Export selected textures")).data)["texture-1_height.png"]);
    const seen = await height();
    await page.getByRole("button", { name: "Brightness", exact: true }).click();
    await rest();
    assert.notDeepEqual(seen, await height());
  });
}

await check("a Draco-compressed model opens", async () => {
  const { upload, save } = await start();
  const buffer = readFileSync(new URL("./files/draco-box.glb", import.meta.url));
  await upload("Open model", { name: "box.glb", mimeType: "model/gltf-binary", buffer });
  const back = gltf((await save("File", "Export model")).data);
  assert.deepEqual(back.nodes.map((n) => n.name).filter((n) => n === "Box"), ["Box"]);
  // 12 triangles, each with corners of its own.
  assert.equal(back.accessors[back.meshes[0].primitives[0].attributes.POSITION].count, 36);
});

await check("closing right after a change keeps it", async () => {
  const { page, p, drag, listed, rest } = await start();
  await rest(1000);
  await page.keyboard.press("m");
  await drag(await p(341, 634), await p(580, 776));
  await page.reload();
  await listed(1);
});

await check("a photo added while the last session loads is kept, and so is the session", async () => {
  const { page, rest } = await start();
  await rest(1000);
  await page.addInitScript(() => {
    // Slow the old session's photo down, and click as soon as there is something to click.
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (...a) => {
      const bitmap = await decode(...a);
      if (bitmap.width === 1800) await new Promise((r) => setTimeout(r, 1500));
      return bitmap;
    };
    const timer = setInterval(() => {
      const link = document.querySelector(".welcome .link");
      if (!link) return;
      clearInterval(timer);
      link.click();
    }, 5);
  });
  await page.reload();
  await rest(4000);
  assert.deepEqual((await saved(page)).photos, ["sample-facade.jpg", "sample-wall.jpg"]);
});

await check("one unreadable photo does not take the others with it", async () => {
  const { page, cut, listed, menu, rest, toast } = await start();
  await cut([341, 634], [580, 776]);
  await menu("File", "brick wall");
  await rest(1500);
  await saved(page, { photo: 1 });
  await page.reload();
  assert.match(await toast(), /sample-wall\.jpg could not be opened/);
  await listed(1);
});

await check("a failed autosave says so", async () => {
  const { page, cut, toast } = await start();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await cut([341, 634], [580, 776]);
  assert.match(await toast(), /could not keep your work/);
});

await check("storage that never answers does not hold everything up", async () => {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => {
    IDBFactory.prototype.open = () => ({});
  });
  const { cut, count, toast } = await start(context);
  assert.match(await toast(), /does not keep your work/);
  await cut([341, 634], [580, 776]);
  assert.equal(await count(), 1);
});

await check("a second tab does not overwrite the first", async () => {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  const first = await start(context);
  await first.cut([341, 634], [580, 776]);
  await first.rest(1000);
  const page = await open(context);
  const second = hands(page);
  await page.getByText("open in another tab").waitFor();
  await second.row("texture 1").click();
  await page.keyboard.press("Delete");
  await second.rest(1000);
  assert.equal((await saved(page)).rips, 1);
  // Reloading the first tab must not mistake its own old page for another tab.
  await first.page.reload();
  await first.listed(1);
  assert.match(await first.toast(), /left off/);
});

/** A model file for the upload dialog. */
const file = (name, text) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });

await check("every material of a model survives", async () => {
  const { upload, save } = await start();
  const corners = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\n";
  await upload("Open model", file("two.obj", `${corners}usemtl red\nf 1 2 3 4\nusemtl blue\nf 5 6 7 8\n`));
  const { materials } = gltf((await save("File", "Export model")).data);
  assert.deepEqual(materials.map((m) => m.name).sort(), ["blue", "red"]);
});

await check("a rigged model keeps its bones and animation", async () => {
  const { upload, save } = await start();
  const floats = (...v) => Buffer.from(new Float32Array(v).buffer);
  const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const parts = [
    [floats(0, 0, 0, 1, 0, 0, 0, 1, 0), { componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    [Buffer.from([0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]), { componentType: 5121, count: 3, type: "VEC4" }],
    [floats(1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0), { componentType: 5126, count: 3, type: "VEC4" }],
    [floats(...one, ...one), { componentType: 5126, count: 2, type: "MAT4" }],
    [floats(0, 1), { componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] }],
    [floats(0, 0, 0, 1, 0, 0, 0.38, 0.92), { componentType: 5126, count: 2, type: "VEC4" }],
  ];
  let byteOffset = 0;
  const bufferViews = parts.map(([b]) => {
    const view = { buffer: 0, byteOffset, byteLength: b.length };
    byteOffset += b.length;
    return view;
  });
  const model = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: "root", children: [2] }, { name: "tip" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    skins: [{ joints: [1, 2], inverseBindMatrices: 3 }],
    animations: [
      { name: "wave", samplers: [{ input: 4, output: 5 }], channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }] },
    ],
    accessors: parts.map(([, a], bufferView) => ({ bufferView, ...a })),
    bufferViews,
    buffers: [
      {
        byteLength: byteOffset,
        uri: `data:application/octet-stream;base64,${Buffer.concat(parts.map(([b]) => b)).toString("base64")}`,
      },
    ],
  };
  await upload("Open model", file("rig.gltf", JSON.stringify(model)));
  const back = gltf((await save("File", "Export model")).data);
  assert.deepEqual(back.skins[0].joints.map((j) => back.nodes[j].name), ["root", "tip"]);
  assert.equal(back.animations[0].name, "wave");
});

// Some errors are caused on purpose above; anything else is a real problem.
const expected = /could not be decoded|overlap on the atlas|Depth model|net::ERR_FAILED/;
problems.splice(0, problems.length, ...problems.filter((p) => !expected.test(p)));
await finish();
