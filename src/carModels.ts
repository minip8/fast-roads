import type * as THREE from 'three';
import { setCarModelSource } from './carMeshes';

// Content hashes of the model files (vite.config.ts), in the URL so a changed model is never served from a cache.
declare const __CAR_MODELS__: Record<string, string>;

let gltfLoader: Promise<{ loadAsync(url: string): Promise<{ scene: THREE.Group }> }> | null = null;
const loaded = new Map<string, Promise<THREE.Object3D>>();

function loader() {
  gltfLoader ??= Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]).then(([{ GLTFLoader }, { MeshoptDecoder }]) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder));
  gltfLoader.catch(() => { gltfLoader = null; });
  return gltfLoader;
}

function loadCarModel(url: string): Promise<THREE.Object3D> {
  let p = loaded.get(url);
  if (!p) {
    const v = __CAR_MODELS__[url];
    p = loader().then((l) => l.loadAsync(v ? `${url}?v=${v}` : url)).then((gltf) => gltf.scene);
    p.catch(() => loaded.delete(url));
    loaded.set(url, p);
  }
  return p;
}

export function installCarModels() { setCarModelSource(loadCarModel); }
