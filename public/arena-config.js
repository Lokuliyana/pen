export const DESK_WIDTH = 7.2;
export const DESK_DEPTH = 4.4;
export const DESK_THICKNESS = .21;
export const FLOOR_Y = -2.97;
export const MIN_PULL = .035;
export const MAX_PULL = 1.5;
export const ROUND_RESULT_MS = 8000;
export const TURN_MS = 20000;

export const arenas = {
  small: {name: 'Small', width: 5.4, depth: 3.3, description: 'Short gaps and quick confrontations.'},
  classic: {name: 'Classic', width: DESK_WIDTH, depth: DESK_DEPTH, description: 'Room to attack or reposition.'},
  large: {name: 'Large', width: 9.6, depth: 5.8, description: 'More space for long shots and retreats.'},
  square: {name: 'Square', width: 6, depth: 6, description: 'More room to play across the depth.'},
  narrow: {name: 'Narrow', width: 8, depth: 3.65, description: 'Long lanes with close side edges.'},
};

export const surfaces = {
  classic: {name: 'School wood', friction: .65, roughness: .74, colors: ['#c79056', '#d7a365', '#bd824c'], finish: 'wood', scratches: 59, tip: 'Balanced for direct shots and sweeps.'},
  scratched: {name: 'Scratched wood', friction: .75, roughness: .81, colors: ['#b48761', '#cb9d70', '#a47a54'], finish: 'wood', scratches: 155, tip: 'Take shorter pulls near the edge.'},
  polished: {name: 'Polished wood', friction: .40, roughness: .36, colors: ['#d5ad78', '#f1d3a2', '#c9a374'], finish: 'wood', scratches: 20, tip: 'Use glancing hits to set up sweeps.'},
  dark: {name: 'Dark wood', friction: .58, roughness: .68, colors: ['#553628', '#76503a', '#35251e'], finish: 'wood', scratches: 35, tip: 'Leave some room for follow-through.'},
  laminate: {name: 'Green laminate', friction: .48, roughness: .51, colors: ['#226452', '#40866f', '#1d584f'], finish: 'speckle', scratches: 45, tip: 'Plan for longer repositioning shots.'},
  plastic: {name: 'Smooth plastic', friction: .36, roughness: .46, colors: ['#c7c5bd', '#eeede6', '#a8aca8'], finish: 'plain', scratches: 12, tip: 'Feather the power to stay on the desk.'},
  rough: {name: 'Rough wood', friction: .87, roughness: .91, colors: ['#9d6d46', '#bb8a56', '#916239'], finish: 'wood', scratches: 95, tip: 'Use close-range precision.'},
  rubber: {name: 'Rubber coated', friction: 1, roughness: .96, colors: ['#4c5055', '#61676a', '#42494d'], finish: 'speckle', scratches: 8, tip: 'Close the gap before attacking.'},
  backbench: {name: 'Backbench desk', friction: .69, roughness: .78, colors: ['#a96831', '#d39a52', '#965c2d'], finish: 'wood', scratches: 210, tip: 'Use measured power to hold position.'},
};

export function matchConfig(data) {
  return {
    arena: typeof data?.arena === 'string' && Object.hasOwn(arenas, data.arena) ? data.arena : 'classic',
    surface: typeof data?.surface === 'string' && Object.hasOwn(surfaces, data.surface) ? data.surface : 'classic',
  };
}
