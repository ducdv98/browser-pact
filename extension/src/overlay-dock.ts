import { clampDockPosition, clampFraction, defaultDockPosition, dockRevealMs, dockView, dockVisibility, tuckFor } from './dock.ts';
import type { DockPosition, DockState } from './dock.ts';
import type { OverlayRequest } from './overlay-messages.ts';
import { fromTouch } from './overlay-gate.ts';
import { pageFocus, restoreFocus } from './page-focus.ts';
import { listen } from './kept-listeners.ts';

function button(label: string) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  return element;
}

export function createDock(send: (request: OverlayRequest) => void, isAgentInput: (event: Event) => boolean,
    inputArmed: () => boolean) {
  const element = document.createElement('aside');
  element.className = 'dock';
  element.dataset.testid = 'dock';
  element.tabIndex = -1;
  element.setAttribute('aria-label', 'Browser Pact controls');
  const grip = document.createElement('div');
  grip.className = 'grip';
  grip.dataset.testid = 'dock-grip';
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
  tab.dataset.testid = 'dock-tab';
  const rec = document.createElement('span');
  rec.dataset.testid = 'recording-mark';
  rec.textContent = 'REC';
  rec.className = 'rec';
  rec.hidden = true;
  element.append(grip, content, tab, rec);

  /** What each button does, and the one that was clicked since the last release of the mouse. */
  const uses = new WeakMap<Element, () => void>();
  let clicked: Element | undefined;
  listen<MouseEvent>(element, 'click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('button') : null;
    const use = control && uses.get(control);
    if (!use || !event.isTrusted || isAgentInput(event)) return;
    if (event.detail && !fromTouch(event)) clicked = control;
    use();
  });
  // A press must not take the focus off the field the Agent types in: its next key would go to the Dock.
  listen(element, 'mousedown', (event) => event.preventDefault());

  let view: ReturnType<typeof dockView> | undefined;
  let controlState: DockState['control'] | undefined;
  let recording = false;
  let handoff = false;
  let revealTimer: number | undefined;
  let position = defaultDockPosition;
  /** Where the page's focus was when the Person moved it into the Dock with Tab. */
  let cameFrom: Element | null = null;
  let drag: { id: number; offsetX: number; offsetY: number; original: DockPosition; moved: boolean } | undefined;

  const focused = () => {
    const active = (element.getRootNode() as ShadowRoot).activeElement;
    return active instanceof HTMLElement && element.contains(active) ? active : null;
  };
  const buttons = () => (tab.hidden ? [...controls.children] as HTMLElement[] : [tab]);
  function focusButton(control: HTMLElement | undefined) {
    const from = cameFrom;
    control?.focus({ preventScroll: true, focusVisible: true });
    cameFrom = from;
  }
  // Chrome's own Tab leads here while the Person has control.
  listen<FocusEvent>(element, 'focusin', ({ relatedTarget }) => {
    if (!(relatedTarget instanceof Node && element.contains(relatedTarget))) {
      cameFrom = relatedTarget instanceof Element ? relatedTarget : null;
    }
  });

  /** Puts the focus back on the page, where the Agent's next key belongs. */
  function returnFocus() {
    const active = focused();
    if (!active) return;
    restoreFocus(cameFrom);
    if (focused()) active.blur();
  }

  function place(hadFocus = focused() !== null) {
    const tucked = tuckFor(position, view?.canTuck ?? false);
    tab.hidden = !tucked;
    tab.dataset.side = tucked ?? '';
    grip.hidden = content.hidden = Boolean(tucked);
    element.classList.toggle('tucked', Boolean(tucked));
    const size = { width: element.offsetWidth, height: element.offsetHeight };
    const insetX = tucked ? 0 : Math.min(8, Math.max(0, (innerWidth - size.width) / 2));
    const insetY = tucked ? 0 : Math.min(8, Math.max(0, (innerHeight - size.height) / 2));
    const { x, y } = clampDockPosition({ ...position, tucked }, {
      width: innerWidth - 2 * insetX,
      height: innerHeight - 2 * insetY,
    }, size);
    element.style.left = `${insetX + x}px`;
    element.style.top = `${insetY + y}px`;
    // The button that had the focus may be hidden or gone now. After Stop there is none, and the page's
    // field does not get the focus: a held Enter would go there.
    if (hadFocus) {
      // Chrome takes the focus off a hidden button only later.
      const active = focused();
      if (!active || !buttons().includes(active)) focusButton(buttons()[0]);
    }
  }

  function save() {
    send({ type: 'position', position });
  }

  function updateVisibility() {
    const { hidden, recordingMark } = dockVisibility(recording, revealTimer !== undefined, handoff);
    if (hidden) {
      cancelDrag();
      returnFocus();
    }
    element.hidden = hidden;
    rec.hidden = !recordingMark;
    if (!hidden) place();
  }

  function setRecording(active: boolean, awaitingHandoff = false) {
    if (active === recording && awaitingHandoff === handoff) return;
    recording = active;
    handoff = awaitingHandoff;
    clearTimeout(revealTimer);
    revealTimer = undefined;
    updateVisibility();
  }

  uses.set(tab, () => {
    position = { ...position, tucked: null };
    place();
    save();
  });

  listen<PointerEvent>(grip, 'pointerdown', (event) => {
    if (!event.isTrusted || inputArmed() || isAgentInput(event) || !event.isPrimary || event.button !== 0) return;
    const rect = element.getBoundingClientRect();
    drag = { id: event.pointerId, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, original: position, moved: false };
    grip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  function cancelDrag() {
    if (!drag) return;
    if (grip.hasPointerCapture(drag.id)) grip.releasePointerCapture(drag.id);
    position = drag.original;
    drag = undefined;
    place();
  }

  // Follow the active pointer across the viewport even when Chrome drops capture.
  listen<PointerEvent>(window, 'pointermove', (event) => {
    if (!event.isTrusted || inputArmed() || isAgentInput(event) || event.pointerId !== drag?.id) return;
    if (!(event.buttons & 1)) {
      cancelDrag();
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    drag.moved = true;
    position = {
      x: clampFraction((event.clientX - drag.offsetX - 8) / Math.max(1, innerWidth - element.offsetWidth - 16)),
      y: clampFraction((event.clientY - drag.offsetY - 8) / Math.max(1, innerHeight - element.offsetHeight - 16)),
      tucked: null,
    };
    place();
  }, { capture: true });
  listen<PointerEvent>(window, 'pointerup', (event) => {
    if (!event.isTrusted || inputArmed() || isAgentInput(event) || event.pointerId !== drag?.id) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    const { moved } = drag;
    drag = undefined;
    if (!moved) return;
    if (view?.canTuck) {
      const tucked = event.clientX <= 8 ? 'left' : event.clientX >= innerWidth - 8 ? 'right'
        : position.x === 0 ? 'left' : position.x === 1 ? 'right' : null;
      position = { ...position, tucked, x: tucked ? Number(tucked === 'right') : position.x };
    }
    place();
    save();
  }, { capture: true });
  listen<PointerEvent>(window, 'pointercancel', (event) => {
    if (event.isTrusted && !inputArmed() && !isAgentInput(event) && event.pointerId === drag?.id) cancelDrag();
  }, { capture: true });
  listen(window, 'blur', cancelDrag);

  return {
    element,
    place,
    cancelDrag,
    setRecording,
    revealRecording() {
      if (!recording || handoff) return;
      const wasHidden = revealTimer === undefined;
      clearTimeout(revealTimer);
      revealTimer = window.setTimeout(() => {
        revealTimer = undefined;
        updateVisibility();
      }, dockRevealMs);
      if (wasHidden) updateVisibility();
    },
    returnFocus,
    /**
     * The Person pressed and released a button. While an action runs the Dock gets no click of it; otherwise the click
     * has come already.
     */
    released(control: Element) {
      const done = clicked === control;
      clicked = undefined;
      if (!done && control.isConnected && buttons().includes(control as HTMLElement)) uses.get(control)?.();
    },
    /** Tab moves through the Dock's buttons, then back to the page. */
    moveFocus(backward: boolean) {
      if (element.hidden) return;
      const all = buttons();
      const active = focused();
      if (!active) cameFrom = pageFocus();
      const next = active ? all.indexOf(active) + (backward ? -1 : 1) : backward ? all.length - 1 : 0;
      if (all[next]) focusButton(all[next]);
      else returnFocus();
    },
    dragging(event: Event) {
      return event instanceof PointerEvent && drag?.id === event.pointerId;
    },
    setPosition(saved: DockPosition) {
      if (drag) return;
      position = saved;
      place();
    },
    render(state: DockState) {
      setRecording(state.recording === true, state.userReason === 'handoff');
      const next = dockView(state);
      // The Agent's own Tab must pass the Dock by. moveFocus() brings the Person here instead.
      const tabIndex = state.control === 'AGENT_CONTROL' || state.control === 'AGENT_PAUSED' ? -1 : 0;
      const swap = controlState !== state.control || view?.line1 !== next.line1;
      controlState = state.control;
      if (!swap && JSON.stringify(view) === JSON.stringify(next)) return;
      const hadFocus = focused() !== null;
      const buttonsChanged = view?.buttons.join() !== next.buttons.join();
      view = next;
      mark.textContent = next.mark ?? '';
      mark.hidden = !next.mark;
      line1.textContent = next.line1;
      line2.textContent = next.line2;
      if (buttonsChanged) {
        controls.replaceChildren(...next.buttons.map((action) => {
          const control = button(action);
          uses.set(control, () => send({ type: 'action', action }));
          return control;
        }));
      }
      for (const control of [tab, ...controls.children] as HTMLElement[]) control.tabIndex = tabIndex;
      place(hadFocus);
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
  :host([data-capture]) :not(.blocker, .modal-probe) { visibility: hidden !important; }
  .blocker { position: absolute; inset: 0; pointer-events: auto; touch-action: none; }
  .modal-probe { position: absolute; z-index: 1; inset: 0; pointer-events: auto; }
  .dock {
    color-scheme: light dark;
    position: absolute;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: max-content;
    max-width: 100vw;
    max-height: 100vh;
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
  .rec { color: light-dark(#b91c1c, #fca5a5); font-weight: 650; }
  .line2 { overflow-wrap: anywhere; max-width: 320px; }
  .controls { display: flex; flex-wrap: wrap; gap: 4px; }
  .controls:not(:empty) { margin-top: 5px; }
  .grip { cursor: grab; padding: 8px 3px; user-select: none; touch-action: none; }
  button { font: inherit; padding: 3px 7px; cursor: pointer; }
  [hidden] { display: none !important; }
`;
