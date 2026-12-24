import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { coverUv, type CoveredMesh } from "../core/cover";
import { findSurfaces } from "../core/surfaces";
import { store, type Finish, type Fit, type ModelKind } from "../doc";
import { onRender, surface, type Surface } from "../engine";
import { blobs } from "../files";
import { tools } from "../tools";
import { toast } from "../ui";

interface Part extends CoveredMesh {
  mesh: THREE.Mesh;
  /** The materials the model came with, and which one each triangle uses. */
  originals: THREE.Material[];
  usedBy: Int32Array;
}

/** Every model is shown at this radius, whatever its real size. */
const RADIUS = 2.8;

const key = (part: number, s: number) => `${part}:${s}`;

/** The model view: click a surface to cover it with the selected texture, or drop one on it. */
export class ModelView {
  scope: "face" | "part" = "face";
  /** Surface being adjusted in the options bar. */
  current: string | null = null;
  onChange?: () => void;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
  private controls: OrbitControls;
  private root = new THREE.Group();
  private parts: Part[] = [];
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private glow: THREE.Mesh;
  private sun = new THREE.DirectionalLight("#fff4e2", 2.2);
  private loaded = "";
  private applied = "";
  private queued = false;
  private hovered: string | null = null;
  /** Set once someone turns the model, so resizing the panel leaves their view alone. */
  private turned = false;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    host.prepend(this.renderer.domElement);

    const env = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = env.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.6;
    // High up, so it brushes past the walls and shows what sticks out of them.
    const sun = this.sun;
    sun.position.set(4, 8, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    for (const side of ["left", "bottom"] as const) sun.shadow.camera[side] = -6;
    for (const side of ["right", "top"] as const) sun.shadow.camera[side] = 6;
    this.scene.add(sun, this.root);

    this.glow = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: "#ffffff",
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        side: THREE.DoubleSide,
      }),
    );
    this.scene.add(this.glow);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.addEventListener("change", () => this.redraw());
    this.controls.addEventListener("start", () => {
      this.turned = true;
    });
    const grip = () => {
      const { ROTATE, PAN, DOLLY } = THREE.MOUSE;
      const left = tools.current === "hand" ? PAN : tools.current === "zoom" ? DOLLY : ROTATE;
      this.controls.mouseButtons = { LEFT: left, MIDDLE: PAN, RIGHT: PAN };
    };
    tools.on(grip);
    grip();
    this.pointer();

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    store.on(() => void this.sync());
    onRender((id) => this.refreshTexture(id));
    void this.sync();
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.turned) this.frame();
    this.redraw();
  }

  redraw(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.renderer.render(this.scene, this.camera);
    });
  }

  private pointer(): void {
    const el = this.renderer.domElement;
    let from: { x: number; y: number } | null = null;
    el.addEventListener("pointerdown", (e) => {
      from = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    });
    el.addEventListener("pointermove", (e) => {
      if (e.buttons) return;
      this.hoverAt(e);
      el.style.cursor = this.hovered ? "pointer" : "grab";
    });
    el.addEventListener("pointerleave", () => {
      this.hovered = null;
      this.highlight();
    });
    el.addEventListener("pointerup", (e) => {
      const click = from && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5;
      from = null;
      if (!click || tools.current === "hand" || tools.current === "zoom") return;
      const hit = this.pick(e);
      this.current = hit;
      if (hit) {
        const finish = store.doc.model.finishes[hit];
        if (e.altKey) this.clear();
        else if (e.shiftKey && finish) store.select([finish.rip]);
        else if (tools.current !== "select" && store.active && finish?.rip !== store.active.id) {
          this.paint(hit, store.active.id);
        }
      }
      this.highlight();
      this.onChange?.();
    });
  }

  /** Lights up the surface at a point on screen, also while a texture is dragged over it. */
  hoverAt(at: { clientX: number; clientY: number } | null): void {
    const hit = at && this.pick(at);
    if (hit === this.hovered) return;
    this.hovered = hit;
    this.highlight();
  }

  dropAt(at: { clientX: number; clientY: number }, rip: string): void {
    const hit = this.pick(at);
    this.current = hit;
    if (hit) this.paint(hit, rip);
    this.hoverAt(null);
    this.onChange?.();
  }

  private pick(e: { clientX: number; clientY: number }): string | null {
    const box = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(
        ((e.clientX - box.left) / box.width) * 2 - 1,
        1 - ((e.clientY - box.top) / box.height) * 2,
      ),
      this.camera,
    );
    const hit = ray.intersectObjects(
      this.parts.map((p) => p.mesh),
      false,
    )[0];
    if (!hit?.face) return null;
    const part = this.parts.findIndex((p) => p.mesh === hit.object);
    return key(part, this.parts[part].surfaces.of[Math.floor(hit.face.a / 3)]);
  }

  /** The surfaces a click affects: one, or all of the same part. */
  private group(id: string): string[] {
    if (this.scope === "face") return [id];
    const part = Number(id.split(":")[0]);
    return Array.from({ length: this.parts[part].surfaces.count }, (_, i) => key(part, i));
  }

  private highlight(): void {
    const id = this.hovered;
    const positions: number[] = [];
    if (id && this.parts.length) {
      const part = this.parts[Number(id.split(":")[0])];
      const wanted = new Set(this.group(id).map((k) => Number(k.split(":")[1])));
      part?.surfaces.of.forEach((s, t) => {
        if (wanted.has(s)) for (let i = 0; i < 9; i++) positions.push(part.world[t * 9 + i]);
      });
    }
    this.glow.geometry.dispose();
    this.glow.geometry = new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    this.glow.visible = positions.length > 0;
    this.redraw();
  }

  paint(id: string, rip: string): void {
    const seamless = store.rip(rip)?.seam.mode !== "off";
    for (const k of this.group(id)) {
      const [p, s] = k.split(":").map(Number);
      const part = this.parts[p];
      const old = store.doc.model.finishes[k];
      const fit: Fit = !part.surfaces.flat[s] && part.uv ? "uv" : seamless ? "tile" : "fill";
      store.doc.model.finishes[k] = old ? { ...old, rip } : { rip, fit, scale: 1, turn: 0 };
    }
    store.commit();
  }

  finish(): Finish | null {
    return (this.current && store.doc.model.finishes[this.current]) || null;
  }

  /** Changes the current surface, or its whole part, from the toolbar. */
  adjust(change: Partial<Finish>, live = false): void {
    if (!this.current) return;
    for (const k of this.group(this.current)) {
      const f = store.doc.model.finishes[k];
      if (f) Object.assign(f, change);
    }
    if (live) store.touch(false);
    else store.commit();
  }

  clear(): void {
    if (!this.current) return;
    for (const k of this.group(this.current)) delete store.doc.model.finishes[k];
    store.commit();
  }

  private async sync(): Promise<void> {
    const { model, rips } = store.doc;
    const want = `${model.kind}:${model.file ?? ""}`;
    if (want !== this.loaded) {
      this.loaded = want;
      this.current = null;
      this.hovered = null;
      this.highlight();
      try {
        const object = model.kind === "file" ? await loadFile(model.file, model.name) : build(model.kind);
        if (this.loaded !== want) return;
        this.adopt(object, model.kind === "file" && !/\.(obj|fbx)$/i.test(model.name ?? ""));
      } catch (error) {
        this.release();
        toast(error instanceof Error ? error.message : String(error), true);
      }
      this.applied = "";
    }
    const state = JSON.stringify([model.finishes, rips.map((r) => [r.id, r.w, r.h])]);
    if (state !== this.applied) {
      this.applied = state;
      this.parts.forEach((_, i) => this.cover(i));
      for (const [id, m] of this.materials) {
        if (store.rip(id)) continue;
        for (const t of [m.map, m.normalMap, m.roughnessMap]) t?.dispose();
        m.dispose();
        this.materials.delete(id);
      }
      this.redraw();
    }
    this.onChange?.();
  }

  /** Takes the model away and frees the memory it holds on the graphics card. */
  private release(): void {
    for (const { mesh, originals } of this.parts) {
      mesh.geometry.dispose();
      for (const m of originals) {
        for (const value of Object.values(m)) if (value instanceof THREE.Texture) value.dispose();
        m.dispose();
      }
    }
    this.parts = [];
    this.root.clear();
  }

  /** Takes over a loaded object: splits it into surfaces and frames it. */
  private adopt(object: THREE.Object3D, fromTop: boolean): void {
    this.release();
    this.root.add(object);
    // Measure at the model's own size, not at the previous one's scale.
    this.root.position.set(0, 0, 0);
    this.root.scale.setScalar(1);
    this.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    const extent = box.getSize(new THREE.Vector3());
    const k = (RADIUS * 2) / Math.max(1e-6, extent.length());
    // Scale the view, not the model, so an export keeps its real size.
    this.root.scale.setScalar(k);
    const center = box.getCenter(new THREE.Vector3()).multiplyScalar(k);
    this.root.position.copy(center).negate();
    this.root.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    object.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    const turned = new Set<THREE.Material>();
    this.parts = meshes.map((mesh) => {
      const flat = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      if (!flat.getAttribute("normal")) flat.computeVertexNormals();
      const pos = flat.getAttribute("position");
      const world = new Float32Array(pos.count * 3);
      const p = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).toArray(world, i * 3);
      }
      const source = flat.getAttribute("uv");
      const uv = source ? new Float32Array(pos.count * 2) : null;
      if (uv) for (let i = 0; i < pos.count; i++) uv.set([source.getX(i), source.getY(i)], i * 2);
      mesh.geometry = flat;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const originals = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (flat.getAttribute("tangent")) {
        // They belong to the old texture coordinates. Without them, viewers work out new ones.
        flat.deleteAttribute("tangent");
        for (const m of originals) {
          if (m instanceof THREE.MeshStandardMaterial && !turned.has(m)) m.normalScale.y *= -1;
          turned.add(m);
        }
      }
      const usedBy = new Int32Array(pos.count / 3);
      if (originals.length > 1) {
        for (const g of flat.groups) usedBy.fill(g.materialIndex ?? 0, g.start / 3, (g.start + g.count) / 3);
      }
      return { mesh, surfaces: findSurfaces(world), world, uv, fromTop, originals, usedBy };
    });
    this.frame();
  }

  frame(): void {
    this.turned = false;
    // From a fixed direction, find the spot where the model fills the pane edge to edge.
    const back = new THREE.Vector3(0.62, 0.36, 1).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const { min, max } = box;
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(
      (i) => new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z),
    );
    const tall = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.88;
    const along = (axis: THREE.Vector3, slope: number) => {
      const high = Math.max(...corners.map((c) => c.dot(back) + c.dot(axis) / slope));
      const low = Math.max(...corners.map((c) => c.dot(back) - c.dot(axis) / slope));
      return { shift: ((high - low) * slope) / 2, distance: (high + low) / 2 };
    };
    const x = along(right, tall * this.camera.aspect);
    const y = along(up, tall);
    this.controls.target.copy(right.multiplyScalar(x.shift)).addScaledVector(up, y.shift);
    this.camera.position.copy(this.controls.target).addScaledVector(back, Math.max(x.distance, y.distance));
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.redraw();
  }

  /** Walks the sun around the model, an eighth of a circle at a time. */
  turnLight(): void {
    this.sun.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
    this.redraw();
  }

  zoom(k: number): void {
    this.turned = true;
    this.camera.position.sub(this.controls.target).divideScalar(k).add(this.controls.target);
    this.controls.update();
    this.redraw();
  }

  /** Points a material at the latest pixels of its texture and of its maps. */
  private dress(m: THREE.MeshStandardMaterial, s: Surface): void {
    const picture = (canvas: HTMLCanvasElement, old: THREE.Texture | null) => {
      const t = old ?? new THREE.CanvasTexture(canvas);
      // The canvas changes size between previews and full renders, which needs a fresh upload.
      t.dispose();
      t.image = canvas;
      t.flipY = false;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      t.needsUpdate = true;
      return t;
    };
    m.map = picture(s.canvas, m.map);
    m.map.colorSpace = THREE.SRGBColorSpace;
    if (Boolean(s.maps) !== Boolean(m.normalMap)) m.needsUpdate = true;
    if (s.maps) {
      m.normalMap = picture(s.maps.normal, m.normalMap);
      // One picture for all three, which is how glTF stores them.
      m.aoMap = m.roughnessMap = m.metalnessMap = picture(s.maps.orm, m.roughnessMap);
    } else {
      m.normalMap?.dispose();
      m.roughnessMap?.dispose();
      m.normalMap = m.aoMap = m.roughnessMap = m.metalnessMap = null;
    }
    m.roughness = s.maps ? 1 : 0.92;
    m.metalness = s.maps ? 1 : 0;
  }

  private material(id: string): THREE.MeshStandardMaterial {
    let m = this.materials.get(id);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
      // Coordinates count from the top, so up in the normal map is down for three.js.
      m.normalScale.set(1, -1);
      this.dress(m, surface(id) ?? { canvas: document.createElement("canvas"), maps: null, version: 0, full: false });
      this.materials.set(id, m);
    }
    m.name = store.rip(id)?.name ?? "texture";
    return m;
  }

  private refreshTexture(id: string): void {
    const m = this.materials.get(id);
    const s = surface(id);
    if (!m || !s) return;
    this.dress(m, s);
    this.redraw();
  }

  /** Writes texture coordinates and material groups for one part. */
  private cover(index: number): void {
    const part = this.parts[index];
    const { surfaces, mesh, originals, usedBy } = part;
    const { finishes } = store.doc.model;
    const covers = Array.from({ length: surfaces.count }, (_, s) => {
      const finish = finishes[key(index, s)];
      const rip = finish && store.rip(finish.rip);
      return rip && { ...finish, w: rip.w, h: rip.h };
    });
    // Coordinates that one of the model's own textures relies on stay as they were.
    const textured = originals.map((m) => "map" in m && Boolean(m.map));
    const uv = coverUv(part, (s) => covers[s], (t) => !part.fromTop && !textured[usedBy[t]]);

    const materials = [...originals];
    const buckets: number[][] = originals.map(() => []);
    const slots = new Map<string, number>();
    surfaces.of.forEach((s, t) => {
      const id = covers[s]?.rip;
      if (!id) {
        buckets[usedBy[t]].push(t);
        return;
      }
      let slot = slots.get(id);
      if (slot === undefined) {
        slot = materials.push(this.material(id)) - 1;
        slots.set(id, slot);
        buckets.push([]);
      }
      buckets[slot].push(t);
    });

    const order = new Uint32Array(surfaces.of.length * 3);
    mesh.geometry.clearGroups();
    let at = 0;
    buckets.forEach((list, slot) => {
      if (list.length) mesh.geometry.addGroup(at, list.length * 3, slot);
      for (const t of list) for (let i = 0; i < 3; i++) order[at++] = t * 3 + i;
    });
    mesh.geometry.setIndex(new THREE.BufferAttribute(order, 1));
    mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    mesh.material = materials;
  }

  /** The model as it looks now, at its original size, with the textures inside the file. */
  async exportGlb(): Promise<Blob> {
    const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
    // Not a copy: copies of rigged models lose the link to their bones.
    const [object] = this.root.children;
    if (!object) throw new Error("There is no model to export.");
    const out = await new GLTFExporter().parseAsync(object, { binary: true, animations: object.animations });
    return new Blob([out as ArrayBuffer], { type: "model/gltf-binary" });
  }
}

const plain = () =>
  new THREE.MeshStandardMaterial({ color: "#b9b6b0", roughness: 0.95, side: THREE.DoubleSide });

function named(geometry: THREE.BufferGeometry, name: string, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, plain());
  mesh.name = name;
  mesh.position.set(x, y, z);
  return mesh;
}

function build(kind: Exclude<ModelKind, "file">): THREE.Object3D {
  if (kind === "box") return named(new THREE.BoxGeometry(2, 2, 2), "Box");
  if (kind === "cylinder") return named(new THREE.CylinderGeometry(0.8, 0.8, 2.4, 48), "Cylinder");
  if (kind === "sphere") return named(new THREE.SphereGeometry(1.2, 64, 32), "Sphere");
  if (kind === "plane") return named(new THREE.PlaneGeometry(3, 2), "Plane");
  return house();
}

/** A small gabled house, to try textures on without having a model ready. */
function house(): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "House";
  const gable = new THREE.Shape();
  gable.moveTo(-1.6, 0).lineTo(1.6, 0).lineTo(1.6, 1.9).lineTo(0, 3.1).lineTo(-1.6, 1.9).closePath();
  const walls = named(new THREE.ExtrudeGeometry(gable, { depth: 4, bevelEnabled: false }), "Walls", 0, 0, -2);
  const slope = Math.atan2(1.2, 1.6);
  const roof = [-1, 1].map((side) => {
    const slab = named(new THREE.BoxGeometry(2.35, 0.1, 4.5), side < 0 ? "Roof left" : "Roof right");
    slab.rotation.z = -side * slope;
    slab.position.set(side * 0.91, 2.5, 0);
    return slab;
  });
  const chimney = named(new THREE.BoxGeometry(0.42, 1.3, 0.42), "Chimney", 0.85, 3, -0.9);
  const door = named(new THREE.BoxGeometry(0.75, 1.45, 0.08), "Door", 0, 0.725, 2.02);
  const ground = named(new THREE.BoxGeometry(5.6, 0.12, 6.2), "Ground", 0, -0.06, 0);
  g.add(walls, ...roof, chimney, door, ground);
  return g;
}

async function loadFile(id: string | undefined, name = "model.glb"): Promise<THREE.Object3D> {
  const blob = id && blobs.get(id);
  if (!blob) throw new Error("The model file is missing from this project.");
  const url = URL.createObjectURL(blob);
  try {
    const ext = name.toLowerCase().split(".").pop();
    let object: THREE.Object3D;
    if (ext === "obj") {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      object = await new OBJLoader().loadAsync(url);
    } else if (ext === "fbx") {
      const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
      object = await new FBXLoader().loadAsync(url);
    } else {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
      const { DRACOLoader } = await import("three/examples/jsm/loaders/DRACOLoader.js");
      const draco = new DRACOLoader();
      try {
        const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setDRACOLoader(draco);
        const gltf = await loader.loadAsync(url);
        object = gltf.scene;
        object.animations = gltf.animations;
      } finally {
        draco.dispose();
      }
    }
    let meshes = 0;
    object.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes++;
    });
    if (!meshes) throw new Error(`${name} has no meshes in it.`);
    return object;
  } finally {
    URL.revokeObjectURL(url);
  }
}
