import {surfaces} from './arena-config.js';

function noise(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function spot(ctx, x, y, radius, center) {
  const wash = ctx.createRadialGradient(x, y, 0, x, y, radius);
  wash.addColorStop(0, center);
  wash.addColorStop(1, 'transparent');
  ctx.fillStyle = wash;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function woodGrain(ctx, w, h, scale, style, random) {
  const knotX = w * .57;
  const knotY = h * .38;
  const dark = style === 'dark';
  const polished = style === 'polished';
  const rough = style === 'rough';
  for (let y = 0; y < h; y += scale * .53) {
    const spread = Math.abs(y - knotY);
    const bend = (y < knotY ? -1 : 1) * Math.exp(-spread / (h * .17)) * (dark ? 23 : 9) * scale;
    const width = (.24 + random() * (rough ? 2.25 : 1.1)) * scale;
    ctx.strokeStyle = random() > .72 ? 'rgba(255,229,185,.18)' :
      'rgba(54,25,12,' + (random() * (polished ? .12 : dark ? .52 : .31)) + ')';
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let x = -4 * scale; x <= w + 14 * scale; x += 12 * scale) {
      const grain = Math.sin(x / (91 * scale) + y / (18 * scale)) * 3 * scale +
        Math.sin(x / (28 * scale) + y / (10 * scale)) * .66 * scale;
      const knot = Math.exp(-(((x - knotX) / (w * .17)) ** 2));
      ctx.lineTo(x, y + grain + knot * bend);
    }
    ctx.stroke();
  }
  if (dark || rough) {
    ctx.fillStyle = dark ? '#2b160d66' : '#50301e3d';
    for (const fraction of [.26, .73]) ctx.fillRect(0, h * fraction, w, scale * 1.8);
  }
}

function wear(ctx, w, h, scale, density, random) {
  for (let i = 0; i < density; i++) {
    const x = random() * w;
    const y = random() * h;
    const length = (3 + random() ** 2 * 62) * scale;
    const angle = random() * Math.PI * 2;
    const dx = Math.cos(angle) * length;
    const dy = Math.sin(angle) * length;
    ctx.lineWidth = (.35 + random() * 1.15) * scale;
    ctx.strokeStyle = random() > .62 ? '#fff0c06b' : '#35261b54';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + dx * .6 - dy * .12, y + dy * .6 + dx * .12, x + dx, y + dy);
    ctx.stroke();
  }
}

function backbench(ctx, w, h, scale, random) {
  for (let i = 0; i < 31; i++) {
    spot(ctx, random() * w, random() * h, (14 + random() * 82) * scale,
      i % 3 ? '#532b1545' : '#ddd4bc8a');
  }
  wear(ctx, w, h, scale, w * h / (650 * scale * scale), random);

  // The old pencil groove and inkwell are recessed markings on the playing surface.
  const y = h * .105;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * .35, y);
  ctx.lineTo(w * .64, y);
  ctx.strokeStyle = '#edbc7c';
  ctx.lineWidth = 13 * scale;
  ctx.stroke();
  ctx.strokeStyle = '#35251d';
  ctx.lineWidth = 9 * scale;
  ctx.stroke();
  ctx.strokeStyle = '#9c724d';
  ctx.lineWidth = 2 * scale;
  ctx.stroke();
  ctx.lineCap = 'butt';

  const tx = w * .76;
  const r = 15 * scale;
  const hole = ctx.createRadialGradient(tx - r * .25, y - r * .2, 0, tx, y, r);
  hole.addColorStop(0, '#0e0c09');
  hole.addColorStop(.8, '#19130e');
  hole.addColorStop(1, '#6d4326');
  ctx.fillStyle = hole;
  ctx.beginPath();
  ctx.arc(tx, y, r, 0, Math.PI * 2);
  ctx.fill();

  for (const [x, z, angle, words] of [[.14, .69, -.19, 'P + R'], [.69, .61, .12, 'last row'], [.51, .82, -.08, 'III  III']]) {
    ctx.save();
    ctx.translate(x * w, z * h);
    ctx.rotate(angle);
    ctx.font = (24 * scale) + 'px cursive';
    ctx.fillStyle = '#292328a8';
    ctx.fillText(words, 0, 0);
    ctx.restore();
  }
  ctx.strokeStyle = '#30254563';
  ctx.lineWidth = 1.7 * scale;
  const x = w * .80;
  const z = h * .81;
  ctx.beginPath();
  ctx.moveTo(x, z + 12 * scale);
  ctx.lineTo(x + 34 * scale, z - 5 * scale);
  ctx.lineTo(x + 8 * scale, z - 13 * scale);
  ctx.lineTo(x + 18 * scale, z + 17 * scale);
  ctx.closePath();
  ctx.stroke();
}

export function paintDesktop(surface, width, depth, pixelsPerUnit = 144) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * pixelsPerUnit);
  canvas.height = Math.round(depth * pixelsPerUnit);
  const w = canvas.width;
  const h = canvas.height;
  const scale = pixelsPerUnit / 144;
  const ctx = canvas.getContext('2d');
  const {colors, finish, scratches} = surfaces[surface];
  const random = noise(4215 + Object.keys(surfaces).indexOf(surface) * 337);
  const finishColor = ctx.createLinearGradient(0, 0, w * .68, h);
  finishColor.addColorStop(0, colors[0]);
  finishColor.addColorStop(.55, colors[1]);
  finishColor.addColorStop(1, colors[2]);
  ctx.fillStyle = finishColor;
  ctx.fillRect(0, 0, w, h);

  if (finish === 'wood') woodGrain(ctx, w, h, scale, surface, random);
  if (surface === 'rubber') {
    const step = Math.max(2, scale * 5.5);
    for (let y = step / 2; y < h; y += step) for (let x = y % (step * 2); x < w; x += step) {
      ctx.fillStyle = '#11171a55';
      ctx.fillRect(x, y, step * .45, step * .38);
      ctx.fillStyle = '#dee6ed30';
      ctx.fillRect(x, y - step * .20, step * .41, step * .16);
    }
  } else {
    const grains = finish === 'wood' ? 42 : surface === 'laminate' ? 19 : 13;
    for (let i = 0; i < w * h / (grains * scale * scale); i++) {
      const x = random() * w;
      const y = random() * h;
      ctx.fillStyle = i % 3 ? '#fff7da22' : '#21191330';
      ctx.fillRect(x, y, (surface === 'laminate' ? 2 : 1.3) * scale, .8 * scale);
    }
  }

  wear(ctx, w, h, scale, scratches * width * depth / 31.68, random);
  if (surface === 'backbench') backbench(ctx, w, h, scale, random);
  if (surface === 'laminate' || surface === 'plastic') {
    ctx.strokeStyle = surface === 'laminate' ? '#b9dfc47a' : '#ffffff95';
    ctx.lineWidth = 3 * scale;
    ctx.strokeRect(3 * scale, 3 * scale, w - 6 * scale, h - 6 * scale);
  }
  return canvas;
}
