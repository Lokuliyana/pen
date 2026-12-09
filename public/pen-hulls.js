import {Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {ConvexHull} from 'three/addons/math/ConvexHull.js';
import {normalizePen} from './pen-model.js';
import {profiles} from './profiles.js';

export const HULL_PADDING = .012;
const loader = new GLTFLoader();
const readAsset = typeof window === 'undefined'
  ? async url => {
    const {readFile} = await import('node:fs/promises');
    const file = await readFile(url);
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  }
  : async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not load pen geometry.');
    return response.arrayBuffer();
  };

async function loadHull(type, spec) {
  const data = await readAsset(new URL('./assets/' + type + '.glb', import.meta.url));
  const {scene} = await loader.parseAsync(data, '');
  const pen = normalizePen(scene, spec);
  pen.updateMatrixWorld(true);

  const points = [];
  pen.traverse(mesh => {
    if (!mesh.isMesh) return;
    const positions = mesh.geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      points.push(new Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld));
    }
  });
  const hull = new ConvexHull().setFromPoints(points);
  const vertices = new Set();
  for (const {edge} of hull.faces) {
    vertices.add(edge.head().point);
    vertices.add(edge.next.head().point);
    vertices.add(edge.prev.head().point);
  }
  const height = -Math.min(...[...vertices].map(point => point.y)) + HULL_PADDING;
  return [type, {vertices: Float32Array.from([...vertices].flatMap(point => point.toArray())), height}];
}

export const penHulls = Object.fromEntries(await Promise.all(
  Object.entries(profiles).map(([type, spec]) => loadHull(type, spec)
    .catch(() => [type, {height: spec.radius + HULL_PADDING}]))
));
