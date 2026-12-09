import {readFile} from 'node:fs/promises';
import {Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {ConvexHull} from 'three/addons/math/ConvexHull.js';
import {normalizePen} from './public/pen-model.js';
import {profiles} from './public/profiles.js';

export const HULL_PADDING = .012;
const loader = new GLTFLoader();

async function loadHull(type, spec) {
  const file = await readFile(new URL('./public/assets/' + type + '.glb', import.meta.url));
  const data = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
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
