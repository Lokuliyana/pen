import {arenas} from './arena-config.js';
import {profiles} from './profiles.js';

function distanceToPen(origin, dx, dz, pose, type, strikerRadius) {
  const {y, w} = pose.q;
  const axisX = 1 - 2 * y * y;
  const axisZ = -2 * w * y;
  const x = origin.x - pose.p.x;
  const z = origin.z - pose.p.z;
  const along = axisX * x + axisZ * z;
  const across = axisX * z - axisZ * x;
  const forward = axisX * dx + axisZ * dz;
  const sideways = axisX * dz - axisZ * dx;
  const {length, radius} = profiles[type];
  const half = length / 2 - radius;
  const padding = radius + strikerRadius * .5;
  let nearest = Infinity;

  for (const end of [-half, half]) {
    const delta = along - end;
    const projected = forward * delta + sideways * across;
    const discriminant = projected * projected - delta * delta - across * across + padding * padding;
    if (discriminant < 0) continue;
    const hit = -projected - Math.sqrt(discriminant);
    if (hit > .08) nearest = Math.min(nearest, hit);
  }

  if (Math.abs(sideways) > 1e-6) {
    const edge = sideways > 0 ? -padding : padding;
    const hit = (edge - across) / sideways;
    if (hit > .08 && Math.abs(along + hit * forward) <= half) nearest = Math.min(nearest, hit);
  }
  return nearest;
}

export function aimGuideEnd(state, player, dx, dz, origin = state.pens[player].p) {
  const {width, depth} = arenas[state.config?.arena] ?? arenas.classic;
  const edgeX = dx ? (Math.sign(dx) * width / 2 - origin.x) / dx : Infinity;
  const edgeZ = dz ? (Math.sign(dz) * depth / 2 - origin.z) / dz : Infinity;
  const edge = Math.min(edgeX, edgeZ) - .06;
  const strikerRadius = profiles[state.types[player]].radius;
  let contact = Infinity;
  for (const [index, pose] of state.pens.entries()) {
    if (index === player || state.fallen?.[index]) continue;
    contact = Math.min(contact, distanceToPen(origin, dx, dz, pose, state.types[index], strikerRadius));
  }
  return {distance: Math.min(edge, contact), contact: contact < edge};
}
