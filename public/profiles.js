export const profiles = {
  classic: {name: 'Classic • balanced', length: 1.35, radius: .065, mass: .12,
    friction: .48, bounce: .23, damping: .38, spin: .85, endLoss: .55, axis: 'z'},
  heavy: {name: 'Heavy • stable', length: 1.48, radius: .09, mass: .21,
    friction: .43, bounce: .16, damping: .32, spin: 1.1, endLoss: .85, axis: 'y'},
  grip: {name: 'Grip • controlled', length: 1.25, radius: .057, mass: .14,
    friction: .78, bounce: .12, damping: .65, spin: 1.6, endLoss: .91, axis: 'y'},
  slim: {name: 'Slim • agile', length: 1.58, radius: .057, mass: .075,
    friction: .29, bounce: .32, damping: .28, spin: .48, endLoss: .18, axis: 'z'},
};
export const validPen = value => typeof value === 'string' && Object.hasOwn(profiles, value) ? value : 'classic';

export function flickTransfer(spec, pullFraction, momentArm) {
  const turnFraction = Math.min(1, Math.abs(momentArm) / (spec.length / 2));
  // Apply reduced transfer only to the portion of the pull above the bend in the curve.
  // A deeper pull therefore always delivers at least as much impulse at the same angle.
  const highPull = pullFraction > .45 ? 1 - .45 / pullFraction : 0;
  return 1 - spec.endLoss * highPull * turnFraction ** 2;
}
