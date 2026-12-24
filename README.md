<p align="center">
  <img src="docs/demo.webp" alt="A piece of brick wall is cut out of a photo, made seamless and put on a 3D house, followed by windows, a roof and grass. Then relief is turned on and the light goes round the house" width="820">
</p>

<p align="center">
  <strong>Peel</strong><br>
  Peel textures off your photos and stick them on 3D models.
</p>

<p align="center">
  <a href="https://peel.cobanov.dev">peel.cobanov.dev</a>
</p>

<p align="center">
  <a href="https://github.com/cobanov/peel/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/cobanov/peel?color=ff7a59&labelColor=1a1a1a"></a>
  <a href="https://github.com/cobanov/peel/actions/workflows/ci.yml"><img alt="ci" src="https://img.shields.io/github/actions/workflow/status/cobanov/peel/ci.yml?branch=main&label=ci&color=ff7a59&labelColor=1a1a1a"></a>
  <a href="https://github.com/cobanov/peel/pkgs/container/peel"><img alt="docker" src="https://img.shields.io/badge/ghcr.io-cobanov%2Fpeel-ff7a59?labelColor=1a1a1a"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-ff7a59?labelColor=1a1a1a"></a>
</p>

---

The best brick wall you will ever find is on the side of a building, photographed at
an angle, half in shadow. Getting it onto a model normally takes an image editor to
straighten it, an evening of cloning to hide the seams, a packer for the atlas and a
3D program for the UVs. Peel does the whole run on one screen, in the browser.

Open [peel.cobanov.dev](https://peel.cobanov.dev), or run your own:

```sh
docker run -p 8080:8080 ghcr.io/cobanov/peel
```

- **Any angle.** Pull four corners onto a surface. The perspective is undone and the
  real proportions are worked out from it, so square tiles come out square.
- **Curves too.** Add points to an edge and bend it, for arches, pipes and columns.
- **Seams that hold up.** *Stitch* finds where the pattern really repeats and joins the
  sides along the least visible cut. *Stamp* covers the border with matching patches.
- **Depth from the photo.** Turn on *Relief* and the texture gets normal, roughness,
  ambient occlusion and height maps, so bricks stand out and mortar sinks in. For windows,
  doors and carvings, a small depth model can find the shapes instead.
- **An atlas as you go.** Everything you cut is packed, padded and ready to export.
- **Straight onto the model.** Open a GLB, OBJ or FBX and click the surfaces. Bones,
  animation and the materials you did not touch stay as they were.
- **Nothing is uploaded.** Peel is a folder of static files. There is no server side,
  and photos never leave the browser. The depth model runs there too.

## Use

1. Drop a photo in, or start from one of the two samples.
2. Drag over a surface with **Cut** (`M`) and pull the corners into place. For odd
   shapes, click the four corners with **Cut by corners** (`C`).
3. Pick **Stitch** for bricks, planks and tiles, or **Stamp** for plaster, rust and
   grass. The preview repeats the texture so a bad seam has nowhere to hide.
4. For bumps that catch the light, turn on **Give it depth** under Relief. *Brightness*
   suits bricks, stone and grass; *Shapes (AI)* suits windows and doors. `L` turns the light
   around the model so you can judge them.
5. Choose **Paint model** (`G`) and click the surfaces to cover, or drag a texture
   from the list onto them. Later changes to the texture show up on the model.
6. Export from the File menu.

`1`, `2` and `3` put the photo, the atlas or the model on the large stage. `?` lists
the other shortcuts.

| File | Format |
| --- | --- |
| Photos | Anything the browser can show: JPEG, PNG, WebP, AVIF |
| Models | GLB (Draco and Meshopt too), OBJ, FBX, and glTF with everything in one file |
| Textures | PNG, one by one or all at once, with `_normal`, `_roughness`, `_ao` and `_height` next to those with relief |
| Atlas | PNG and a JSON file with every position, plus the same maps when relief is used |
| Painted model | GLB with the textures and maps inside |
| Project | `.peel`, one file with the photos and the model |

Work is also kept in the browser as you go, and is there again after a reload.

## Host it yourself

There is nothing to configure: no database, no volume, no environment variables.
Everybody's work stays in their own browser.

**Docker.** About 15 MB to download, for amd64 and arm64.

```sh
docker run -d --name peel -p 8080:8080 --restart unless-stopped ghcr.io/cobanov/peel
```

**Compose.** With [`compose.yml`](compose.yml) from this repository:

```sh
docker compose up -d
docker compose pull && docker compose up -d   # upgrade
```

**Any static host.** Unzip `peel-v1.2.0.zip` from the [latest release][latest] into a
folder that a web server can see. Paths are relative, so a subfolder works too.

Put it behind HTTPS if more than one tab matters to you. Only one tab at a time keeps
its work, and browsers offer the lock behind that check on HTTPS and localhost only.

The one thing that comes from elsewhere is the depth model: 27 MB from Hugging Face, the
first time somebody picks *Shapes (AI)*. Everything else works without a connection.

peel.cobanov.dev counts visits. The code here and the Docker image do not.

## Development

```sh
git clone https://github.com/cobanov/peel
cd peel
pnpm install
pnpm dev

pnpm test                        # the core
pnpm build && pnpm test:browser  # the built app, in Chrome
```

Everything that touches pixels is in `src/core`: plain TypeScript with no dependencies
and no DOM, running in a worker so the page stays responsive.

| File | Job |
| --- | --- |
| `geometry.ts` | Homography, bent edges, real proportions from perspective |
| `warp.ts` | Resampling with mipmaps and anisotropic filtering |
| `align.ts` | Finds where a pattern really repeats |
| `stitch.ts` | Minimum-error cut between overlapping sides, blended in two frequency bands |
| `stamp.ts` | Patches picked and nudged to match their surroundings |
| `light.ts` | Flattens shading, matches colour between sides |
| `relief.ts` | Normal, roughness, occlusion and height maps from brightness |
| `pack.ts` | MaxRects packing |
| `surfaces.ts` | Splits a mesh into the surfaces a person would point at |
| `cover.ts` | Texture coordinates that keep a texture upright and unstretched |

`src/views` holds the panels, `src/tools.ts` the tools and `src/doc.ts` the document
and its undo history. The core tests flatten a photo of a known wall and compare it
with the original. The browser checks go from photo to exported model with a real mouse,
then through sixteen situations that could lose work or write a broken file.

Pushing a tag such as `v1.2.0` publishes the zip and the image.

## Limits

- Proportions assume an uncropped photo. For a cropped one, type the size in yourself.
- Relief is a guess, not a measurement. Read from brightness, dark paint can look like a
  dent, so it is off until you turn it on. Normal maps are OpenGL style (green up), as glTF wants.
- Painted surfaces get new texture coordinates. The rest of the model keeps its own.
- The depth model takes about 3 seconds per texture and sees shapes, not grain. On grass and
  gravel, brightness does better.
- A private window in Safari does not keep your work between visits. Save the project there.
- Tested in Chrome, Firefox and Safari on a Mac, and in Safari on a simulated iPad.

## Thanks

The idea comes from [Puck's Texture Ripper](https://puszke.itch.io/pucks-texture-ripper),
which is worth buying. Peel shares no code or artwork with it. For a desktop take, see
[DinoRip](https://github.com/maria-rcks/dinorip) and
[Textract](https://github.com/simonsanchezart/textract).

The depth model is [Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small)
(Apache-2.0), run by [ONNX Runtime](https://onnxruntime.ai).

The sample photos are CC0 from the WordPress Photo Directory:
[brick wall](https://wordpress.org/photos/photo/871692d127/) and
[facade](https://wordpress.org/photos/photo/5768af7bdb/).
Icons are from [Lucide](https://lucide.dev).

## License

MIT. See [LICENSE](LICENSE). The licenses of the bundled libraries and the font are in
`licenses.md`, next to the built app.

[latest]: https://github.com/cobanov/peel/releases/latest
