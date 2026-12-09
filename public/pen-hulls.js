import {hulls} from './pen-hull-data.js';

export {HULL_PADDING} from './arena-config.js';

export const penHulls = Object.fromEntries(Object.entries(hulls).map(([type, {height, data}]) => {
  const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const vertices = Float32Array.from({length: bytes.length / 4}, (_, index) => view.getFloat32(index * 4, true));
  return [type, {height, vertices}];
}));
