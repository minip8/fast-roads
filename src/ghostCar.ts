import * as THREE from 'three';
import { poseCockpit, type CarMesh, type Cockpit } from './carMeshes';
import { DT } from './config';
import { ghostPose, type GhostLap, type GhostPose } from './ghost';
import type { Vehicle } from './vehicle';

// ============================================================================
// Ghost car: a recorded lap (the best lap here in this car, Timing.ghost, or the autopilot's: the Ghost car setting)
// replayed as a translucent copy of the car's body in step with the lap under way. No physics, no collision, no shadow. It appears at the line when the lap starts and
// disappears there when its own lap ends, and fades out near the camera so it never blocks the view.
// It is made ready while hidden, one step a frame (the body, the model swapped into it, with a renderer its shader
// programs compiled ahead, `compileAsync`, then one frame drawing it unseen), so the frame it first appears on only
// shows it, with no body to build and no translucent program to compile and link (a stall of seconds in software).
// ============================================================================
const OPACITY = 0.42;
const FADE_NEAR = 3, FADE_FAR = 8;     // m from the camera: invisible inside NEAR, full opacity beyond FAR
const TINT = new THREE.Color(0x9fd8ff);

const _pose: GhostPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, steer: 0, dist: 0 };
const _e = new THREE.Euler(0, 0, 0, 'YXZ');

// What the ghost needs of the renderer (WebGLRenderer): none in the tests.
export interface GhostGpu { compileAsync(object: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene): Promise<unknown> }

export class GhostCar {
  enabled = true;                      // the Ghost car setting
  readonly mapPos = { x: 0, z: 0 };    // where it is, for the minimap (valid while shown)
  shown = false;                       // drawn this frame
  ready = false;                       // its body as it is now is built, compiled and drawn once: showing it costs nothing more
  private mesh: CarMesh | null = null;
  private specId = '';
  private cockpit: Cockpit | null = null;   // changes when a car model is swapped in: the new parts need ghosting
  private readonly mats: THREE.Material[] = [];
  private opacity = -1;
  private gen = 0;                     // bumped on every change of the parts: a compile started before it is stale
  private stage: '' | 'compiling' | 'compiled' = '';   // the renderer's part of getting ready
  private warming = false;             // this frame draws it unseen (warmDraw)
  // Fills the depth buffer with the ghost's front surfaces before its colour is drawn, so it reads as one
  // translucent shell rather than every inner panel showing through.
  private readonly depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true });

  constructor(private readonly scene: THREE.Scene, private readonly gpu: GhostGpu | null = null) { this.depthMat.userData.shared = true; }

  // Each frame, before rendering: the car being driven (the ghost is its body), the lap to replay (null: none),
  // when the lap under way started (Timing.lapStart), and the camera it is seen from.
  update(car: Vehicle, g: GhostLap | null, lapStart: number | null, simTime: number, alpha: number, camera: THREE.Camera) {
    // the lap time of the pose the car is drawn at (it is interpolated a tick behind simTime)
    const t = lapStart == null ? -1 : simTime - (1 - alpha) * DT - lapStart;
    if (this.mesh && car.spec.id !== this.specId) this.removeMesh();   // another car: its body is built again
    if (this.warming) this.warmDraw(false);
    this.shown = this.enabled && g != null && t >= g.t0 && t <= g.lapTime;
    if (!this.shown || !g) {
      if (this.mesh) this.mesh.root.visible = false;
      // made ready while enabled, a lap or not yet (a first valid lap becomes the ghost at the line it starts at)
      if (this.enabled) this.prepare(car, camera);
      return;
    }
    // (not ready yet: whatever is left is done now)
    if (!this.mesh) this.build(car);
    const m = this.mesh!;
    if (m.cockpit !== this.cockpit) this.ghostify(m);

    const p = ghostPose(g, t, _pose);
    m.root.position.set(p.x, p.y, p.z);
    m.root.quaternion.setFromEuler(_e.set(p.pitch, p.yaw, p.roll, 'YXZ'));
    const own = car.mesh.wheels, spin = p.dist / car.spec.wheelRadius;
    for (let k = 0; k < m.wheels.length; k++) {
      const w = m.wheels[k];
      w.pivot.position.copy(own[k].pivot.position);   // the car's own suspension: not recorded, and close enough
      w.pivot.rotation.y = k < 2 ? p.steer : 0;
      w.spinner.rotation.x = spin;
    }
    poseCockpit(m.cockpit, p.steer);
    this.mapPos.x = p.x; this.mapPos.z = p.z;
    this.fade(camera);
  }

  // Fade it for the camera it is about to be seen from (also the rear-view mirror's, for its pass).
  fade(camera: THREE.Camera) {
    const m = this.mesh;
    if (!this.shown || !m) return;
    const d = camera.position.distanceTo(m.root.position);
    const a = OPACITY * Math.min(1, Math.max(0, (d - FADE_NEAR) / (FADE_FAR - FADE_NEAR)));
    m.root.visible = a > 0.01;
    if (Math.abs(a - this.opacity) > 0.005) { this.opacity = a; for (const mat of this.mats) mat.opacity = a; }
  }

  dispose() { this.removeMesh(); this.depthMat.dispose(); }

  private removeMesh() {
    if (this.warming) this.warmDraw(false);
    if (this.mesh) { this.scene.remove(this.mesh.root); this.mesh.dispose(); }
    this.mesh = null; this.specId = ''; this.cockpit = null; this.mats.length = 0;
    this.gen++; this.ready = false; this.stage = '';
  }

  // One step a frame while hidden: build the body; ghost what a model swap put in it (the swap arrives after the
  // build, from the loaded model's promise); compile its programs for this scene's lights and fog without blocking;
  // then one frame drawing it unseen. Without a renderer it is ready once ghosted.
  private prepare(car: Vehicle, camera: THREE.Camera) {
    const m = this.mesh;
    if (!m) { this.build(car); this.mesh!.root.visible = false; return; }
    if (m.cockpit !== this.cockpit) { this.ghostify(m); return; }
    if (this.ready || this.stage === 'compiling') return;
    if (!this.gpu) { this.ready = true; return; }
    if (this.stage === 'compiled') { this.warmDraw(true); return; }
    const gen = this.gen;
    this.stage = 'compiling';
    this.gpu.compileAsync(m.root, camera, this.scene).then(() => { if (gen === this.gen) this.stage = 'compiled'; },
      (err: unknown) => { if (gen === this.gen) this.stage = 'compiled'; console.warn('Ghost car: compiling ahead failed', err); });
  }

  // One frame drawing every part (none culled) at opacity 0 and without the depth twins' depth: nothing shows, but the
  // renderer uploads the geometry and makes each program's first use (where a driver without parallel compiling
  // links it: seconds on a software renderer).
  private warmDraw(on: boolean) {
    this.warming = on;
    const m = this.mesh;
    this.depthMat.depthWrite = !on;
    if (m) m.root.traverse((o) => { if (o instanceof THREE.Mesh) o.frustumCulled = !on; });
    if (!on) {
      if (m) { m.root.visible = false; this.ready = true; }
      this.stage = '';
      return;
    }
    m!.root.visible = true;
    for (const mat of this.mats) mat.opacity = 0;
    this.opacity = 0;
  }

  // The car's body, built again for the ghost (and rebuilt when the car is switched).
  private build(car: Vehicle) {
    this.removeMesh();
    this.specId = car.spec.id;
    this.mesh = car.spec.mesh(car.spec);
    this.mesh.root.name = 'ghost';
    this.scene.add(this.mesh.root);
    this.ghostify(this.mesh);
  }

  // Every part not yet ghosted gets a translucent copy of its material (the originals may be a loaded model's,
  // shared with the player's car: never changed), casts no shadow, and gets a depth-only twin drawn first.
  private ghostify(m: CarMesh) {
    this.cockpit = m.cockpit;
    this.gen++; this.ready = false; this.stage = '';
    if (m.cockpit.screen) m.cockpit.screen.mesh.visible = false;   // no live instruments in the ghost
    const copies = new Map<THREE.Material, THREE.Material>(), parts: THREE.Mesh[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Mesh && !o.userData.ghost) parts.push(o); });
    this.mats.length = 0;
    for (const o of parts) {
      o.userData.ghost = true;
      o.castShadow = o.receiveShadow = false;
      const ghostMat = (src: THREE.Material) => {
        let c = copies.get(src);
        if (!c) {
          c = src.clone();
          c.userData = {};
          c.transparent = true; c.depthWrite = false; c.opacity = OPACITY;
          if (c instanceof THREE.MeshPhysicalMaterial) c.transmission = 0;
          if (c instanceof THREE.MeshStandardMaterial) { c.emissive.copy(TINT); c.emissiveIntensity = 0.18; c.envMapIntensity *= 0.5; }
          copies.set(src, c);
          if (!src.userData.shared) src.dispose();
        }
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(ghostMat) : ghostMat(o.material as THREE.Material);
      o.renderOrder = 11;
      const depth = new THREE.Mesh(o.geometry, this.depthMat);
      depth.userData.ghost = true; depth.renderOrder = 10;
      o.add(depth);
    }
    // the parts already ghosted before a model swap are gone (their materials with them): keep the live ones
    m.root.traverse((o) => { if (o instanceof THREE.Mesh && o.material !== this.depthMat) for (const mat of [o.material as THREE.Material | THREE.Material[]].flat()) if (!this.mats.includes(mat)) this.mats.push(mat); });
    this.opacity = -1;
  }
}
