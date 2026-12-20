import { defaultDockPosition, dockView } from './dock.ts';
import type { DockPosition, DockState } from './dock.ts';
import type { OverlayRequest } from './overlay-messages.ts';

function button(label: string) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  return element;
}

export function createDock(send: (request: OverlayRequest) => void) {
  const element = document.createElement('aside');
  element.className = 'dock';
  element.setAttribute('aria-label', 'Browser Pact controls');
  const grip = document.createElement('div');
  grip.className = 'grip';
  grip.title = 'Move Dock';
  grip.textContent = '⠿';
  const content = document.createElement('div');
  const heading = document.createElement('div');
  heading.className = 'heading';
  const mark = document.createElement('span');
  mark.setAttribute('aria-hidden', 'true');
  const line1 = document.createElement('span');
  heading.append(mark, line1);
  const line2 = document.createElement('div');
  line2.className = 'line2';
  const controls = document.createElement('div');
  controls.className = 'controls';
  content.append(heading, line2, controls);
  const tab = button('Controls');
  element.append(grip, content, tab);

  let view: ReturnType<typeof dockView> | undefined;
  let position = defaultDockPosition;
  let drag: { id: number; offsetX: number; offsetY: number; original: DockPosition; moved: boolean } | undefined;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));

  function place() {
    const tucked = view?.canTuck ? position.tucked : null;
    tab.hidden = !tucked;
    grip.hidden = content.hidden = Boolean(tucked);
    element.classList.toggle('tucked', Boolean(tucked));
    const padding = tucked ? 0 : 8;
    const width = Math.max(0, innerWidth - element.offsetWidth - padding * 2);
    const height = Math.max(0, innerHeight - element.offsetHeight - padding * 2);
    element.style.left = `${padding + width * (tucked ? Number(tucked === 'right') : position.x)}px`;
    element.style.top = `${padding + height * position.y}px`;
  }

  function save() {
    send({ type: 'position', position });
  }

  tab.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    position = { ...position, tucked: null };
    place();
    save();
  });

  grip.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    const rect = element.getBoundingClientRect();
    drag = { id: event.pointerId, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, original: position, moved: false };
    grip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  function cancelDrag() {
    if (!drag) return;
    position = drag.original;
    drag = undefined;
    place();
  }

  // Follow the active pointer across the viewport even when Chrome drops capture.
  window.addEventListener('pointermove', (event) => {
    if (!event.isTrusted || event.pointerId !== drag?.id) return;
    if (!(event.buttons & 1)) {
      cancelDrag();
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    drag.moved = true;
    position = {
      x: clamp((event.clientX - drag.offsetX - 8) / Math.max(1, innerWidth - element.offsetWidth - 16)),
      y: clamp((event.clientY - drag.offsetY - 8) / Math.max(1, innerHeight - element.offsetHeight - 16)),
      tucked: null,
    };
    place();
  }, true);
  window.addEventListener('pointerup', (event) => {
    if (!event.isTrusted || event.pointerId !== drag?.id) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    const { moved } = drag;
    drag = undefined;
    if (!moved) return;
    if (view?.canTuck) {
      const tucked = position.x === 0 ? 'left' : position.x === 1 ? 'right' : null;
      position = { ...position, tucked };
    }
    place();
    save();
  }, true);
  window.addEventListener('pointercancel', (event) => {
    if (event.isTrusted && event.pointerId === drag?.id) cancelDrag();
  }, true);
  window.addEventListener('blur', cancelDrag);

  return {
    element,
    place,
    cancelDrag,
    setPosition(saved: DockPosition) {
      if (drag) return;
      position = saved;
      place();
    },
    render(state: DockState) {
      const next = dockView(state);
      if (JSON.stringify(view) === JSON.stringify(next)) return;
      const swap = view?.line1 !== next.line1;
      const buttonsChanged = view?.buttons.join() !== next.buttons.join();
      view = next;
      mark.textContent = next.mark ?? '';
      mark.hidden = !next.mark;
      line1.textContent = next.line1;
      line2.textContent = next.line2;
      if (buttonsChanged) {
        controls.replaceChildren(...next.buttons.map((action) => {
          const control = button(action);
          control.addEventListener('click', (event) => {
            if (event.isTrusted) send({ type: 'action', action });
          });
          return control;
        }));
      }
      place();
      if (swap && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        content.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 140 });
      }
    },
  };
}

export const overlayStyles = `
  :host {
    all: initial !important;
    position: fixed !important;
    inset: 0 !important;
    width: auto !important;
    height: auto !important;
    max-width: none !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    overflow: visible !important;
    background: transparent !important;
    pointer-events: none !important;
  }
  :host::backdrop { pointer-events: none !important; background: transparent !important; }
  :host([data-capture]) :not(.blocker) { visibility: hidden !important; }
  .blocker { position: absolute; inset: 0; pointer-events: auto; touch-action: none; }
  .dock {
    color-scheme: light dark;
    position: absolute;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: max-content;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    overflow: auto;
    padding: 8px 10px;
    border: 1px solid light-dark(#bdc5cb, #596068);
    border-radius: 10px;
    box-shadow: 0 3px 16px #0003;
    background: light-dark(#fff, #202328);
    color: light-dark(#181a1e, #f2f4f7);
    font: 13px/1.35 system-ui, sans-serif;
    pointer-events: auto;
  }
  .dock.tucked { padding: 3px; }
  .heading { display: flex; gap: 6px; font-weight: 650; }
  .line2 { overflow-wrap: anywhere; max-width: 320px; }
  .controls { display: flex; flex-wrap: wrap; gap: 4px; }
  .controls:not(:empty) { margin-top: 5px; }
  .grip { cursor: grab; padding: 8px 3px; user-select: none; touch-action: none; }
  button { font: inherit; padding: 3px 7px; cursor: pointer; }
  [hidden] { display: none !important; }
`;
