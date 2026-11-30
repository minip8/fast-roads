// The ghost car (src/ghostCar.ts) is made ready while hidden, one step a frame, so the frame it first appears on
// builds and compiles nothing: before, that frame built the body and compiled its programs (a stall of seconds on a
// software renderer). No renderer here: `compileAsync` is a fake that resolves when told.
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CARS } from '../src/cars';
import type { CarMesh } from '../src/carMeshes';
import type { GhostLap } from '../src/ghost';
import { GhostCar, type GhostGpu } from '../src/ghostCar';
import type { Vehicle } from '../src/vehicle';

// A lap standing still at the origin for 10 s.
const N = 101, zeros = () => new Float64Array(N);
const LAP: GhostLap = { lapTime: 10, t0: 0, h: 0.1, tEnd: 10, n: N, x: zeros(), y: zeros(), z: zeros(), yaw: zeros(), pitch: zeros(), roll: zeros(), steer: zeros(), dist: zeros(), bytes: 0 };

// A car of `id` whose spec counts the bodies built from it (the ghost builds its own) and keeps the last.
function carOf(id: 'drift' | 'lcgt3') {
  const built: CarMesh[] = [];
  const spec = { ...CARS[id], mesh: (s: typeof CARS[typeof id]) => { const m = CARS[id].mesh(s); built.push(m); return m; } };
  return { car: { spec, mesh: CARS[id].mesh(CARS[id]) } as unknown as Vehicle, built };
}

function fakeGpu() {
  const calls: THREE.Object3D[] = [], pending: (() => void)[] = [];
  const gpu: GhostGpu = { compileAsync: (o) => { calls.push(o); return new Promise<void>((r) => pending.push(r)); } };
  const finish = async () => { for (const r of pending.splice(0)) r(); await Promise.resolve(); await Promise.resolve(); };
  return { gpu, calls, finish };
}

const camera = new THREE.PerspectiveCamera();
camera.position.set(0, 0, 50);   // far enough: the ghost is drawn at its full opacity
const parts = (root: THREE.Object3D) => { const out: THREE.Mesh[] = []; root.traverse((o) => { if (o instanceof THREE.Mesh) out.push(o); }); return out; };
const mats = (root: THREE.Object3D) => new Set(parts(root).flatMap((o) => [o.material as THREE.Material | THREE.Material[]].flat()));

describe('ghost car', () => {
  it('is built, compiled and drawn unseen before the lap it replays starts, then only shown', async () => {
    const scene = new THREE.Scene(), { gpu, calls, finish } = fakeGpu(), ghost = new GhostCar(scene, gpu);
    const { car, built } = carOf('drift');
    const frame = (lapStart: number | null, simTime = 0) => ghost.update(car, LAP, lapStart, simTime, 1, camera);

    frame(null);   // the body, hidden
    expect(built.length).toBe(1);
    const root = scene.getObjectByName('ghost')!;
    expect(root.visible).toBe(false);
    expect(calls.length).toBe(0);
    frame(null);   // its programs, compiled ahead (once, however many frames it takes)
    frame(null);
    expect(calls).toEqual([root]);
    expect(ghost.ready).toBe(false);
    await finish();
    frame(null);   // one frame drawing it unseen: every part, none culled, at opacity 0, the depth twins writing no depth
    expect(root.visible).toBe(true);
    for (const o of parts(root)) expect(o.frustumCulled).toBe(false);
    for (const m of mats(root)) {
      if (m.colorWrite) expect(m.opacity).toBe(0);
      else expect(m.depthWrite).toBe(false);
    }
    frame(null);   // ready, hidden again
    expect(ghost.ready).toBe(true);
    expect(root.visible).toBe(false);
    for (const o of parts(root)) expect(o.frustumCulled).toBe(true);
    for (const m of mats(root)) if (!m.colorWrite) expect(m.depthWrite).toBe(true);

    frame(0, 0.5);   // the lap starts: shown, nothing built or compiled
    expect(ghost.shown).toBe(true);
    expect(root.visible).toBe(true);
    expect(built.length).toBe(1);
    expect(calls.length).toBe(1);
    for (const m of mats(root)) if (m.colorWrite) expect(m.opacity).toBeCloseTo(0.42);
    ghost.dispose();
  });

  it('is made ready again after a model swap and for another car, and not at all while switched off', async () => {
    const scene = new THREE.Scene(), { gpu, calls, finish } = fakeGpu(), ghost = new GhostCar(scene, gpu);
    const a = carOf('lcgt3');
    ghost.enabled = false;
    for (let k = 0; k < 3; k++) ghost.update(a.car, LAP, null, 0, 1, camera);
    expect(a.built.length).toBe(0);
    expect(scene.getObjectByName('ghost')).toBeUndefined();

    ghost.enabled = true;
    const ready = async (car: Vehicle) => {
      for (let k = 0; k < 6 && !ghost.ready; k++) { ghost.update(car, null, null, 0, 1, camera); await finish(); }
      expect(ghost.ready).toBe(true);
    };
    await ready(a.car);   // (no lap yet: a first valid lap becomes the ghost at the line)
    expect(calls.length).toBe(1);
    // a model swapped in (as carMeshes.ts does when the file has loaded): new parts, a new cockpit
    const m = a.built[0], extra = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    m.root.add(extra); m.cockpit = { ...m.cockpit };
    ghost.update(a.car, null, null, 0, 1, camera);
    expect(ghost.ready).toBe(false);
    expect((extra.material as THREE.Material).transparent).toBe(true);   // ghosted while hidden
    await ready(a.car);
    expect(calls.length).toBe(2);

    const b = carOf('drift');   // another car: its body, built and made ready while hidden
    ghost.update(b.car, null, null, 0, 1, camera);
    expect(scene.getObjectsByProperty('name', 'ghost').length).toBe(1);
    expect(b.built.length).toBe(1);
    await ready(b.car);
    expect(calls.length).toBe(3);
    ghost.dispose();
    expect(scene.getObjectByName('ghost')).toBeUndefined();
  });

  it('is ready once ghosted without a renderer', () => {
    const scene = new THREE.Scene(), ghost = new GhostCar(scene), { car, built } = carOf('drift');
    ghost.update(car, LAP, null, 0, 1, camera);
    ghost.update(car, LAP, null, 0, 1, camera);
    expect(ghost.ready).toBe(true);
    ghost.update(car, LAP, 0, 0.5, 1, camera);
    expect(ghost.shown).toBe(true);
    expect(built.length).toBe(1);
  });
});
