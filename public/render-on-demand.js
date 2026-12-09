export function renderOnDemand(draw, isVisible) {
  let scheduled = false;

  function requestRender() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(now => {
      scheduled = false;
      if (isVisible() && draw(now)) requestRender();
    });
  }

  return requestRender;
}
