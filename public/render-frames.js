export function renderFrames(draw, {maxHz = Infinity, visible = () => !document.hidden} = {}) {
  let frame;
  let lastDraw = -Infinity;

  function request() {
    frame ??= requestAnimationFrame(update);
  }

  function update(now) {
    frame = undefined;
    if (!visible()) return;
    if (now - lastDraw + .5 < 1000 / maxHz) {
      request();
      return;
    }
    lastDraw = now;
    if (draw(now)) request();
  }

  return request;
}
