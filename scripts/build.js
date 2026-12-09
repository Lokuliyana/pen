import {cp, mkdir, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const output = join(project, 'dist');
const require = createRequire(import.meta.url);
const three = join(dirname(require.resolve('three')), '..');
const socketIO = join(dirname(require.resolve('socket.io')), '..');
const rapier = dirname(require.resolve('@dimforge/rapier3d-compat'));

const configuredURL = process.env.PUBLIC_GAME_SERVER_URL?.trim();
let origin;
if (configuredURL) {
  const url = new URL(configuredURL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const validProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!validProtocol || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('PUBLIC_GAME_SERVER_URL must be an HTTPS origin, without a path or credentials.');
  }
  origin = url.origin;
}

await rm(output, {recursive: true, force: true});
await cp(join(project, 'public'), output, {recursive: true});

const vendorFiles = [
  [three, 'build/three.module.js', 'vendor/three/three.module.js'],
  [three, 'build/three.core.js', 'vendor/three/three.core.js'],
  [three, 'examples/jsm/loaders/GLTFLoader.js', 'vendor/addons/loaders/GLTFLoader.js'],
  [three, 'examples/jsm/utils/BufferGeometryUtils.js', 'vendor/addons/utils/BufferGeometryUtils.js'],
  [three, 'examples/jsm/math/ConvexHull.js', 'vendor/addons/math/ConvexHull.js'],
  [three, 'LICENSE', 'vendor/three/LICENSE'],
  [rapier, 'rapier.es.js', 'vendor/rapier/rapier.es.js'],
  [socketIO, 'client-dist/socket.io.min.js', 'socket.io/socket.io.js'],
  [socketIO, 'client-dist/socket.io.min.js.map', 'socket.io/socket.io.min.js.map'],
];
await Promise.all(vendorFiles.map(async ([root, source, destination]) => {
  const target = join(output, destination);
  await mkdir(dirname(target), {recursive: true});
  await cp(join(root, source), target);
}));
const useVercelSocket = process.env.VERCEL === '1' && !origin;
await writeFile(join(output, 'deployment.js'),
  'export const GAME_SERVER_URL = ' + JSON.stringify(origin) + ';\n' +
  'export const GAME_SOCKET_OPTIONS = ' + JSON.stringify(useVercelSocket ? {
    path: '/api/game-socket', addTrailingSlash: false, transports: ['websocket'],
  } : {}) + ';\n');
console.log('Built the Pen Fight frontend in dist/.');
