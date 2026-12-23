// Keep the appointment dialog inside the visible part of the browser viewport.
// This also handles iOS Safari, where the keyboard may shrink visualViewport
// without changing the layout viewport or CSS vh units.
export function fitBookingDialogToVisualViewport(dialog, win = window, doc = document) {
  const viewport = win.visualViewport;
  if (!viewport) return () => {};
  const body = dialog.querySelector('.dialog-body');
  const media = win.matchMedia('(max-width: 640px)');
  let frame = null;
  let revealOnUpdate = false;
  let disposed = false;
  const properties = ['--booking-vp-top', '--booking-vp-left', '--booking-vp-width', '--booking-vp-height'];

  function update() {
    frame = null;
    if (disposed) return;
    if (!media.matches) {
      properties.forEach((name) => dialog.style.removeProperty(name));
      revealOnUpdate = false;
      return;
    }
    dialog.style.setProperty('--booking-vp-top', `${viewport.offsetTop}px`);
    dialog.style.setProperty('--booking-vp-left', `${viewport.offsetLeft}px`);
    dialog.style.setProperty('--booking-vp-width', `${viewport.width}px`);
    dialog.style.setProperty('--booking-vp-height', `${viewport.height}px`);
    if (revealOnUpdate && body && body.contains(doc.activeElement)) {
      const active = doc.activeElement;
      const field = active.getBoundingClientRect();
      const bounds = body.getBoundingClientRect();
      const margin = 12;
      // Move only the form's scroll area, not the page behind the modal.
      if (field.bottom > bounds.bottom - margin) body.scrollTop += field.bottom - bounds.bottom + margin;
      else if (field.top < bounds.top + margin) body.scrollTop -= bounds.top + margin - field.top;
    }
    revealOnUpdate = false;
  }
  function schedule(reveal = false) {
    revealOnUpdate ||= reveal;
    if (frame === null) frame = win.requestAnimationFrame(update);
  }
  const onResize = () => schedule(true);
  const onScroll = () => schedule(false);
  const onFocus = () => schedule(true);
  viewport.addEventListener('resize', onResize);
  viewport.addEventListener('scroll', onScroll);
  win.addEventListener('resize', onResize);
  dialog.addEventListener('focusin', onFocus);
  schedule(false);
  return () => {
    if (disposed) return;
    disposed = true;
    viewport.removeEventListener('resize', onResize);
    viewport.removeEventListener('scroll', onScroll);
    win.removeEventListener('resize', onResize);
    dialog.removeEventListener('focusin', onFocus);
    if (frame !== null) win.cancelAnimationFrame(frame);
    properties.forEach((name) => dialog.style.removeProperty(name));
  };
}
