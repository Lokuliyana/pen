import {arenas, DESK_WIDTH, DESK_DEPTH, DESK_THICKNESS, FLOOR_Y} from './arena-config.js';

export const playingDesk = {x: 0, z: 0, width: DESK_WIDTH, depth: DESK_DEPTH, height: 0};
export const nearbyDesks = [
  [-5.30, -4.25], [-1.79, -4.38], [1.88, -4.38], [5.39, -4.25], [-5.46, .65], [5.46, .90],
].map(([x, z]) => ({x, z, width: 2.5, depth: 1.42, height: -.40}));

export function classroomDesks(preset) {
  const {width, depth} = arenas[preset] ?? arenas.classic;
  return {
    playing: {...playingDesk, width, depth},
    nearby: nearbyDesks.map(({x, z, ...desk}) => ({
      ...desk,
      x: Math.abs(x) > 5 ? x + Math.sign(x) * Math.max(0, (width - DESK_WIDTH) / 2) : x,
      z: z < -3 ? z - Math.max(0, (depth - DESK_DEPTH) / 2) : z,
    })),
  };
}

export function deskParts({x, z, width, depth, height}) {
  const legHeight = height - FLOOR_Y - .24;
  return {
    top: {size: [width, DESK_THICKNESS, depth], position: [x, height - DESK_THICKNESS / 2, z]},
    apron: {size: [width * .86, .23, depth * .80], position: [x, height - .27, z]},
    legHeight,
    legTopRadius: .065,
    legBaseRadius: .083,
    legs: [-1, 1].flatMap(dx => [-1, 1].map(dz => [
      x + dx * (width / 2 - .20), FLOOR_Y + legHeight / 2, z + dz * (depth / 2 - .17),
    ])),
  };
}
