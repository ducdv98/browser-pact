import { isForeignExtensionFrame, openOrClosedShadowRoot, overlayOutlivesExtension, refusedDragsNeedNoEffect } from '#extension-platform';
import type { DockState } from './dock.ts';
import { createAgentCursor, cursorStyles } from './agent-cursor.ts';
import { createAgentField, fieldStyles } from './agent-field.ts';
import { createDockPointer } from './dock-pointer.ts';
import { elementPickInput } from './element-pick-input.ts';
import { createDock } from './overlay-dock.ts';
import { overlayStyles } from './dock-style.ts';
import { HEARTBEAT_MS, OVERLAY_PORT } from './overlay-messages.ts';
import type { OverlayRequest, OverlayUpdate, RecordingMode, ShortcutList } from './overlay-messages.ts';
import { createGate, fromTouch } from './overlay-gate.ts';
import { listen } from './kept-listeners.ts';
import { nextPaint } from './next-paint.ts';
import { pageFocus, restoreFocus } from './page-focus.ts';
import { leftToBrowser, matchesShortcut } from './shortcut.ts';

const topFrame = window === window.top;
const host = document.createElement('browser-pact-overlay');
host.popover = 'manual';
const shadow = host.attachShadow({ mode: 'closed' });
const style = new CSSStyleSheet();
// Nothing that the overlay left in the page shows, or takes the Person's input, without the extension's style sheet.
style.replaceSync(overlayStyles + fieldStyles + cursorStyles
  + (overlayOutlivesExtension ? ':host { visibility: var(--browser-pact-alive, hidden) !important; }' : ''));
shadow.adoptedStyleSheets = [style];
const field = topFrame ? createAgentField() : undefined;
const blocker = document.createElement('div');
blocker.className = 'blocker';
const pickCover = document.createElement('div');
pickCover.className = 'pick-cover';
pickCover.hidden = true;
if (field) shadow.append(field.edge);
shadow.append(blocker, pickCover);
if (field) shadow.append(field.canvas);
const cursor = topFrame ? createAgentCursor() : undefined;
if (cursor) shadow.append(cursor.element);
const gate = createGate({
  host, blocker,
  overDock: isOverDock,
  reply: (id, result) => send({ type: 'gate-reply', id, result }),
  claim: (nonce) => send({ type: 'claimed', nonce }),
  humanButton: () => send({ type: 'human-button' }),
});
const pickInput = elementPickInput(pickCover, topFrame, send);
const dock = topFrame ? createDock(send, gate.isAgentInput, () => gate.armed) : undefined;
if (dock) shadow.append(dock.element);
const dockPointer = dock && createDockPointer({
  overDock: isOverDock,
  buttonAt: (x, y) => shadow.elementFromPoint(x, y)?.closest('button') ?? null,
  released: dock.released,
  report: (pointer) => send({ type: 'dock-pointer', ...pointer }),
});
let state: DockState | null = null;
let recordingMode: RecordingMode = null;
let shield = false;
/** Command shortcuts that the overlay runs on a Space page. Empty where the browser takes them first. */
let shortcuts: ShortcutList['shortcuts'] = [];
let connection: chrome.runtime.Port | undefined;
/** The page came back from the browser's memory, and the worker has not said yet who is in control. */
let returning = false;
let leaseUntil = 0;
let expiry: number | undefined;
/** What had the focus in this frame when Tab led to the Dock. Chrome clears it when another frame takes the focus. */
let frameFocus: Element | null = null;
const agentPointers = new Set<number>();
const KEY_REPORT_MS = 300;
let keyReportedAt = -KEY_REPORT_MS;
const MOUSE_REPORT_MS = 50;
let mouseReportedAt = -MOUSE_REPORT_MS;
let pressReportedAt = -MOUSE_REPORT_MS;
/** Where the Person's mouse was seen last, on the screen. */
let mousePlace: { x: number; y: number } | undefined;
let heartbeat: number | undefined;

const inputEvents = [
  'pointerdown', 'pointerup', 'pointermove', 'pointerrawupdate', 'pointercancel',
  'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
  'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave',
  'click', 'auxclick', 'dblclick', 'contextmenu',
  'keydown', 'keypress', 'keyup', 'wheel',
  'touchstart', 'touchmove', 'touchend', 'touchcancel',
  'cut', 'copy', 'paste', 'beforeinput',
  'dragstart', 'dragenter', 'dragover', 'dragleave', 'drop',
];

function alive() {
  return !!connection && !!chrome.runtime?.id;
}

function renewLease() {
  leaseUntil = performance.now() + HEARTBEAT_MS;
  send({ type: 'heartbeat' });
  clearTimeout(expiry);
  expiry = window.setTimeout(expire, HEARTBEAT_MS);
}

function expire() {
  if (alive()) renewLease();
  else setState(null);
}

function targetsDock(event: Event) {
  if (!dock) return false;
  let target: Node = host;
  for (let root = target.getRootNode(); root instanceof ShadowRoot; root = target.getRootNode()) target = root.host;
  if (event.target !== target) return false;
  // Enter and Space click a button without a pointer, so the click has no place on the page.
  const point = event instanceof MouseEvent ? event.type === 'click' && event.detail === 0 ? undefined : event
    // Firefox without a touchscreen has no TouchEvent to test against.
    : event.type.startsWith('touch') ? (event as TouchEvent).changedTouches[0] : undefined;
  return point ? isOverDock(point.clientX, point.clientY) : dock.element.contains(shadow.activeElement);
}

function isOverDock(x: number, y: number) {
  if (!dock) return false;
  // A hit test costs much more than this, and a Person can click fast.
  const { left, top, right, bottom } = dock.element.getBoundingClientRect();
  return x >= left && x <= right && y >= top && y <= bottom && dock.element.contains(shadow.elementFromPoint(x, y));
}

function reportMouse({ clientX, clientY, timeStamp }: MouseEvent) {
  // While a button is held, Chrome can send a frame the mouse that is outside it.
  const inside = clientX >= 0 && clientY >= 0 && clientX < innerWidth && clientY < innerHeight;
  // During an action each move counts: one is enough to cut a drag of the Agent.
  if (!shield || !inside || (!gate.armed && performance.now() - mouseReportedAt < MOUSE_REPORT_MS)) return;
  mouseReportedAt = performance.now();
  send({ type: 'mouse-moved', at: performance.timeOrigin + timeStamp });
}

/** Chrome also sends pointerover to a resting mouse, when the shield or the page changes under it. */
function mouseMoved({ type, screenX: x, screenY: y }: PointerEvent) {
  const before = mousePlace;
  if (!before || type === 'pointermove') mousePlace = { x, y };
  return type === 'pointermove' && !!before && (before.x !== x || before.y !== y);
}

function filterInput(event: Event) {
  if (!event.isTrusted) return;
  const overDock = targetsDock(event);
  if (pickInput.filter(event, overDock)) return;
  if (event instanceof PointerEvent && event.pointerType === 'mouse'
    && (event.type === 'pointermove' || event.type === 'pointerover') && !gate.armed && !gate.isAgentInput(event)
    && mouseMoved(event)) {
    dock?.revealRecording();
  }
  // While the gate is armed a key on the Dock can be the Agent's, even after its permit has ended.
  const keyInput = event instanceof KeyboardEvent || (event instanceof MouseEvent && event.type === 'click' && event.detail === 0);
  if (event instanceof PointerEvent && event.type === 'pointerdown') {
    // A touch permit does not know the place of the touch.
    if (overDock && (gate.isAgentInput(event) || (gate.touching && event.pointerType === 'touch'))) agentPointers.add(event.pointerId);
    else agentPointers.delete(event.pointerId);
  }
  // The Dock refuses the Agent's press, and the release that Chrome gets afterwards has no permit.
  const agentClick = event instanceof PointerEvent && agentPointers.has(event.pointerId);
  const agentPoint = gate.isAgentInput(event) || (dockPointer ? dockPointer.atAgentPoint(event, gate.armed) : gate.atAgentPlace(event));
  const agentInput = agentPoint || agentClick;
  // The Agent and the Person share one mouse pointer, so a move after the Agent's press can be the Person's.
  if (event instanceof MouseEvent && !(event.type === 'pointermove' ? agentPoint : agentInput) && !fromTouch(event)) {
    dockPointer?.track(event, gate.armed);
    if (event.type === 'pointermove') reportMouse(event);
    if (overDock) gate.notePerson(event);
    else if (event.type === 'pointerdown' && shield && performance.now() - pressReportedAt > MOUSE_REPORT_MS) {
      pressReportedAt = performance.now();
      send({ type: 'human-press', acting: gate.armed });
    }
  } else if (event.type === 'keydown' && shield && !agentInput && performance.now() - keyReportedAt > KEY_REPORT_MS) {
    keyReportedAt = performance.now();
    send({ type: 'human-key' });
  }
  if (overDock && (agentInput || (gate.armed && keyInput))) {
    // The Dock refuses it, but it did arrive.
    gate.noteSeen(event);
    event.stopImmediatePropagation();
    if (event.type !== 'pointerdown') event.preventDefault();
    return;
  }
  if (overDock && gate.armed && event instanceof MouseEvent && !fromTouch(event)) {
    // The mouse can be here all through an action. The page must not see that, nor scroll, and dockPointer knows
    // what is pressed.
    event.stopImmediatePropagation();
    if (event.type !== 'pointerdown') event.preventDefault();
    return;
  }
  if (overDock && event instanceof MouseEvent && event.type === 'click' && event.detail && !fromTouch(event) && dockPointer?.spent) {
    // Its press has had its effect. Now the button can mean the opposite.
    event.stopImmediatePropagation();
    event.preventDefault();
    return;
  }
  if (overDock && event instanceof KeyboardEvent) {
    // The page must not act on keys meant for the Dock, and a held key must not press a button twice.
    event.stopImmediatePropagation();
    if (event.repeat && event.key !== 'Tab') event.preventDefault();
  }
  // On a Space page the overlay runs the shortcuts, so an access key of the page on the same keys cannot take them.
  if (state && alive() && event instanceof KeyboardEvent) {
    const found = shortcuts.find(({ shortcut }) => matchesShortcut(event, [shortcut]));
    // The Agent's key is for the page, and Firefox must not take it for its command.
    if (found && gate.isAgentInput(event)) event.preventDefault();
    else if (found?.gesture && leftToBrowser(event)) {
      // The page does not get it, but it is not cancelled, so that the browser does.
      event.stopImmediatePropagation();
      return;
    } else if (found) {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.type === 'keydown' && !event.repeat) send({ type: 'shortcut', command: found.command });
      return;
    }
  }
  if (!shield) return;
  if (performance.now() >= leaseUntil) {
    // A busy page can starve the heartbeat; only a dead runtime or port means the worker is gone.
    if (alive()) renewLease();
    else {
      setState(null);
      // An expired blocker can still be this event's already chosen target.
      return;
    }
  }
  if (event instanceof KeyboardEvent && event.type === 'keydown' && event.key === 'Tab'
    && !event.ctrlKey && !event.altKey && !event.metaKey && !gate.armed && !gate.isAgentInput(event)) {
    // The shield keeps Tab from the page, so it leads to the Dock instead.
    event.stopImmediatePropagation();
    event.preventDefault();
    if (dock) dock.moveFocus(event.shiftKey);
    else {
      frameFocus = pageFocus();
      send({ type: 'dock-focus', backward: event.shiftKey });
    }
    return;
  }
  // A drag from outside would reach the page through the Dock, as an event on the overlay's own element.
  const outsideDrag = refusedDragsNeedNoEffect && event instanceof DragEvent;
  if (dock?.dragging(event) || overDock && !outsideDrag) return;
  // The key would miss its field, which has no focus for a moment: it is sent again.
  if (unfocused && event.type === 'keydown' && gate.isAgentInput(event)) gate.holdBack();
  if (gate.admits(event)) return;
  event.stopImmediatePropagation();
  // A cancelled pointerdown would make Chrome hold back the Agent's mousedown too.
  if (event.type !== 'pointerdown') event.preventDefault();
  if (outsideDrag && (event.type === 'dragenter' || event.type === 'dragover') && (event as DragEvent).dataTransfer) {
    (event as DragEvent).dataTransfer!.dropEffect = 'none';
  }
}

function returnFocus() {
  dock?.returnFocus();
  const cleared = !document.activeElement || document.activeElement === document.body;
  if (cleared) restoreFocus(frameFocus);
  frameFocus = null;
}

if (!topFrame) listen(window, 'focus', (event) => { if (event.target === window) returnFocus(); }, { capture: true });
for (const type of inputEvents) listen(window, type, filterInput, { capture: true, passive: false });
/** A field that lost the focus to end the Person's composed text, and has not got it back yet. */
let unfocused: HTMLElement | undefined;

/**
 * The editor of a text field stays composing when the composed text is ended at its start, and the Agent's keys then make
 * no `input` event there. Firefox gives the field a new editor when it is shown again.
 */
function renewEditor(field: HTMLInputElement | HTMLTextAreaElement) {
  const style = field.getAttribute('style');
  const { scrollLeft, scrollTop } = field;
  field.style.setProperty('display', 'none', 'important');
  // Reading the style applies it, without a layout that would move the page.
  void getComputedStyle(field).display;
  if (style === null) field.removeAttribute('style');
  else field.setAttribute('style', style);
  field.scrollTo({ left: scrollLeft, top: scrollTop, behavior: 'instant' });
}

/**
 * A key that the Shield cancels can still start composed text, which nothing can cancel. Taking the focus away ends it,
 * and the page hears of none of it.
 */
function filterComposed(event: Event) {
  if (!event.isTrusted || !shield) return;
  // The text of the Agent's keys is typed, and never composed. A checkbox or a list makes an `input` that has no type.
  const { inputType, data } = event as InputEvent;
  if (event.type === 'input' || event.type === 'beforeinput') {
    if (!inputType?.includes('Composition')) return;
  } else if (event.type === 'textInput' && data) return;
  event.stopImmediatePropagation();
  gate.noteComposed();
  if (event.type !== 'compositionstart') return;
  // The event names only the host of a field that is in a closed shadow root.
  const field = pageFocus() as HTMLElement | null;
  if (!field || field === document.body && unfocused) return;
  field.blur?.();
  unfocused = field;
  // Firefox's editor learns of the composition after this listener, and must not have the focus back by then.
  setTimeout(() => {
    const field = unfocused;
    unfocused = undefined;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) renewEditor(field);
    field?.focus?.({ preventScroll: true });
  });
}

if (overlayOutlivesExtension) {
  for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'textInput', 'input']) {
    listen(window, type, filterComposed, { capture: true });
  }
}

function raiseInto(parent: Element) {
  if (host.parentElement !== parent) parent.append(host);
  if (host.matches(':popover-open')) host.hidePopover();
  host.showPopover();
}

let observed = new WeakSet<ShadowRoot>();
let shadowListeners: AbortController | undefined;
const observerOptions = { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcdoc', 'open'] };

function collectModals(root: Element | ShadowRoot, modals: Element[]) {
  if (root instanceof Element && root.matches('dialog:modal')) modals.push(root);
  modals.push(...root.querySelectorAll('dialog:modal'));
  const visitShadow = (element: Element) => {
    if (element === host || !(element instanceof HTMLElement)) return;
    const shadowRoot = openOrClosedShadowRoot(element);
    if (!shadowRoot) return;
    if (!observed.has(shadowRoot)) {
      observer.observe(shadowRoot, observerOptions);
      shadowListeners ??= new AbortController();
      shadowRoot.addEventListener('focusin', checkShadowFocus, { capture: true, signal: shadowListeners.signal });
      observed.add(shadowRoot);
    }
    collectModals(shadowRoot, modals);
  };
  if (root instanceof Element) visitShadow(root);
  for (const element of root.querySelectorAll('*')) visitShadow(element);
}

function raise() {
  if (!state || (!shield && !dock) || !document.documentElement) return;
  const fullscreen = document.fullscreenElement ?? document.documentElement;
  const modals: Element[] = [];
  collectModals(document.documentElement, modals);
  if (modals.length < 2) {
    raiseInto(modals[0] ?? fullscreen);
  } else {
    // Only descendants of the active modal are hit-testable. Probe the top
    // layer because DOM order and the last focused element can both differ.
    const probe = document.createElement('div');
    probe.className = 'modal-probe';
    shadow.append(probe);
    try {
      for (const modal of modals.reverse()) {
        raiseInto(modal);
        if (shadow.elementFromPoint(0, 0) === probe) break;
      }
    } finally {
      probe.remove();
    }
  }
  dock?.place();
}

function removeForeignFrames(root: ParentNode) {
  if (root instanceof HTMLIFrameElement || root instanceof HTMLFrameElement) removeForeignFrame(root);
  for (const frame of root.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>('iframe, frame')) removeForeignFrame(frame);
}

function removeForeignFrame(frame: HTMLIFrameElement | HTMLFrameElement) {
  if (frame instanceof HTMLIFrameElement && frame.hasAttribute('srcdoc')) return;
  if (isForeignExtensionFrame(frame.src)) {
    frame.remove();
    send({ type: 'foreign-frame-removed' });
  }
}

const observer = new MutationObserver((records) => {
  if (!state) return;
  // document.open() removes the overlay with the rest of the page.
  let repair = !host.isConnected;
  for (const record of records) {
    if (record.type === 'attributes') {
      if (record.target instanceof HTMLIFrameElement || record.target instanceof HTMLFrameElement) {
        removeForeignFrame(record.target);
      } else if (record.target instanceof HTMLDialogElement) {
        repair = true;
      }
    }
    for (const node of record.addedNodes) {
      if (node instanceof Element && node !== host) {
        removeForeignFrames(node);
        const modals: Element[] = [];
        collectModals(node, modals);
        if (modals.length) repair = true;
      }
    }
  }
  if (repair) raise();
});

listen(document, 'fullscreenchange', raise);
function checkShadowFocus(event: Event) {
  // A newly attached shadow root can open a modal before the observer sees it.
  if (!state || !(event.target instanceof HTMLElement) || event.target === host) return;
  const root = openOrClosedShadowRoot(event.target);
  if (!root || observed.has(root)) return;
  queueMicrotask(raise);
}
listen(document, 'focusin', checkShadowFocus, { capture: true });
listen(document, 'toggle', (event) => {
  if (event.target === host) {
    if (!host.matches(':popover-open')) raise();
  } else if (event.target instanceof HTMLElement && event.target.matches(':popover-open')) {
    raise();
  }
}, { capture: true });
listen(window, 'resize', () => dock?.place());

function setState(next: DockState | null) {
  const entering = !state && next;
  state = next;
  if (!next) dockPointer?.reset();
  shield = next?.control === 'AGENT_CONTROL' || next?.control === 'AGENT_PAUSED';
  if (next?.control !== 'USER_CONTROL') pickInput.set(null);
  blocker.hidden = !shield;
  field?.setControl(next?.control);
  cursor?.setControl(next?.control);
  field?.setFront(next?.front === true);
  cursor?.setFront(next?.front === true);
  if (!next) {
    // Nothing of an interrupted burst may outlive its connection.
    gate.release();
    blocker.style.pointerEvents = '';
    blocker.style.visibility = '';
    blocker.style.clipPath = '';
    host.removeAttribute('data-capture');
    recordingMode = null;
    syncVisualVisibility();
    observer.disconnect();
    observed = new WeakSet();
    shadowListeners?.abort();
    shadowListeners = undefined;
    dock?.cancelDrag();
    dock?.setRecording(false);
    host.remove();
    return;
  }
  if (entering) {
    if (dock) send({ type: 'position-get' });
    observer.observe(document, observerOptions);
    removeForeignFrames(document);
  }
  if (shield || dock) {
    if (!host.isConnected) raise();
    dock?.render({ ...next, recording: recordingMode !== null, panelKey: panelKey() });
    dockPointer?.refresh();
  } else {
    host.remove();
  }
}

function panelKey() {
  return shortcuts.find(({ command }) => command === 'open-panel')?.shortcut;
}

function syncVisualVisibility() {
  const capturing = host.hasAttribute('data-capture');
  field?.setVisible(!capturing && recordingMode === null);
  cursor?.setVisible(!capturing && recordingMode !== 'clean');
}

function replyVisibility(port: chrome.runtime.Port, id: number, waitForPaint: boolean) {
  const reply = (painted: boolean) => { if (connection === port) send({ type: 'gate-reply', id, result: { painted } }); };
  if (waitForPaint && host.isConnected && document.visibilityState === 'visible') {
    void nextPaint().then(reply);
  } else reply(!waitForPaint || !host.isConnected);
}

function send(request: OverlayRequest) {
  // The Person asked to take over: open the page now rather than when the worker's update arrives.
  if (request.type === 'action' && request.action === 'Take over') {
    shield = false;
    blocker.hidden = true;
  }
  try {
    connection?.postMessage(request);
  } catch {
    connection?.disconnect();
    disconnected();
  }
}

function disconnected() {
  connection = undefined;
  returning = false;
  clearInterval(heartbeat);
  clearTimeout(expiry);
  heartbeat = undefined;
  setState(null);
  if (chrome.runtime?.id) window.setTimeout(connect, HEARTBEAT_MS / 3);
}

function connect() {
  if (connection || !chrome.runtime?.id) return;
  const port = chrome.runtime.connect({ name: OVERLAY_PORT });
  connection = port;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (connection === port) disconnected();
  });
  port.onMessage.addListener((message: OverlayUpdate) => {
    if (connection !== port) return;
    if (message.type === 'shortcuts') {
      shortcuts = message.shortcuts;
      return;
    }
    if (message.type === 'position') {
      dock?.setPosition(message.position);
      return;
    }
    if (message.type === 'mouse-in-frame') {
      dockPointer?.leave(message.at);
      return;
    }
    if (message.type === 'agent-point') {
      dockPointer?.setAgentPoint(message);
      gate.setAgentPoint(message);
      return;
    }
    if (message.type === 'dock-focus') {
      if (shield && !gate.armed) dock?.moveFocus(message.backward);
      return;
    }
    if (message.type === 'record-mode') {
      recordingMode = message.mode;
      syncVisualVisibility();
      if (state) dock?.render({ ...state, recording: recordingMode !== null, panelKey: panelKey() });
      if ('id' in message) replyVisibility(port, message.id, message.mode !== null);
      return;
    }
    if (message.type === 'action-label' || message.type === 'cursor') {
      if (shield && state?.control === 'AGENT_CONTROL') {
        if (message.type === 'cursor') {
          field?.move(message);
          cursor?.move(message);
        } else {
          cursor?.showLabel(message.label);
        }
      }
      return;
    }
    if (message.type === 'capture-visibility') {
      host.toggleAttribute('data-capture', message.hidden && !!state);
      syncVisualVisibility();
      replyVisibility(port, message.id, host.hasAttribute('data-capture'));
      return;
    }
    if (message.type === 'element-pick-mode') {
      const token = state?.control === 'USER_CONTROL' ? message.token : null;
      pickInput.set(token);
      if (topFrame && token) raise();
      if ('id' in message) send({ type: 'gate-reply', id: message.id, result: !!token && host.isConnected });
      return;
    }
    if (message.type !== 'state') {
      if (message.type === 'gate-arm' && message.inert) dock?.cancelDrag();
      const handle = () => {
        if (message.type === 'gate-focus') returnFocus();
        gate.handle(message);
      };
      // These ask for the field with the focus, which has it again after the timer that is under way.
      if (unfocused && (message.type === 'gate-focus' || message.type === 'gate-check' || message.type === 'gate-mark')) {
        setTimeout(handle);
      } else handle();
      return;
    }
    clearTimeout(expiry);
    if (message.state) {
      leaseUntil = performance.now() + HEARTBEAT_MS;
      expiry = window.setTimeout(expire, HEARTBEAT_MS);
      heartbeat ??= window.setInterval(() => send({ type: 'heartbeat' }), HEARTBEAT_MS / 3);
    } else {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    setState(message.state);
    if (returning) {
      returning = false;
      host.removeAttribute('data-capture');
      syncVisualVisibility();
    }
  });
}

// An extension that was just installed or reloaded can reach a document twice. Only the first overlay connects.
const scope = globalThis as typeof globalThis & { browserPactOverlay?: true };
const first = !scope.browserPactOverlay;
scope.browserPactOverlay = true;
if (first) connect();

// Chrome closes the ports of a page that it keeps for a step back, and does not tell the page.
listen<PageTransitionEvent>(window, 'pageshow', (event) => {
  if (!first || !event.isTrusted || !event.persisted) return;
  const kept = shield ? state : null;
  connection?.disconnect();
  disconnected();
  connect();
  if (!kept || !connection) return;
  // Keep the Person's input out until the worker answers, but show nothing that may be over.
  returning = true;
  setState(kept);
  host.setAttribute('data-capture', '');
  syncVisualVisibility();
});
