import {Box3, Group, Vector3} from 'three';

export function normalizePen(model, spec) {
  const group = new Group();
  group.add(model);
  if (spec.axis === 'z') model.rotation.y = Math.PI / 2;
  else model.rotation.z = -Math.PI / 2;

  const bounds = new Box3().setFromObject(group, true);
  const length = bounds.getSize(new Vector3()).x;
  if (!length) throw new Error('Pen model has no length');
  model.scale.multiplyScalar(spec.length / length);
  bounds.setFromObject(group, true);
  model.position.sub(bounds.getCenter(new Vector3()));
  return group;
}
