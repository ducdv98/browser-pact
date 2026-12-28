import type { PickInput } from './overlay-messages.ts';

const buttonEvents = new Set([
  'pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick',
  'contextmenu', 'touchstart', 'touchend', 'touchcancel', 'dragstart', 'drop',
]);

export function elementPickInput(cover: HTMLElement, topFrame: boolean, send: (message: PickInput) => void) {
  let token: string | null = null;
  let sent = false;
  let held = false;
  let releaseTimer: number | undefined;
  let escapeHeld = false;

  function set(next: string | null) {
    token = next;
    sent = false;
    cover.hidden = !topFrame || !next;
  }

  function filter(event: Event, overDock: boolean) {
    if (!event.isTrusted) return false;
    if (event instanceof KeyboardEvent && event.key === 'Escape' && (token || escapeHeld)) {
      if (event.type === 'keydown' && token && !escapeHeld) send({ type: 'element-pick-input', token });
      escapeHeld = event.type !== 'keyup';
    } else {
      if (!buttonEvents.has(event.type)) return false;
      // A cancellation during a press still owns the rest of that gesture.
      if (event.type === 'pointerdown') {
        clearTimeout(releaseTimer);
        held = !!token && !overDock;
      }
      if (!held && (!token || overDock)) return false;
      if (event.type === 'pointerup' || event.type === 'pointercancel') {
        releaseTimer = window.setTimeout(() => { held = false; }, 500);
      }
      if (event.type === 'click' && event instanceof MouseEvent && event.detail > 0 && token && held && !sent) {
        sent = true;
        send(topFrame ? { type: 'element-pick-input', token, point: { x: event.clientX, y: event.clientY } } :
          { type: 'element-pick-input', token, unavailable: true });
      }
      if (event.type === 'click' || event.type === 'auxclick') held = false;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    return true;
  }

  return { filter, set };
}
