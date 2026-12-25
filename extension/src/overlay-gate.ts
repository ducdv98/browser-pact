import { checkTypingFocus, describeElement, findFocusedElement } from '../../shared/focus.ts';
import { CLAIM_KEY } from './overlay-messages.ts';
import type { AgentPoint, Box, GateRequest, HitResult, Permit, PermitReport } from './overlay-messages.ts';
import { listen } from './kept-listeners.ts';
import { nextPaint } from './next-paint.ts';

const INPUT_NOT_JUDGED = /^(iframe|frame|embed|object|fencedframe|portal)$/;
const MOUSE_TYPES = new Set([
  'pointerdown', 'pointerup', 'pointermove', 'pointerrawupdate', 'pointercancel', 'pointerover', 'pointerout',
  'pointerenter', 'pointerleave', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter',
  'mouseleave', 'click', 'auxclick', 'dblclick', 'contextmenu',
]);
/** Chrome also makes these for a pointer that rests, when the shield or the page changes under it. They show no input. */
const HOVER_TYPES = new Set([
  'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave',
]);
/** What Chrome makes of the end of a press. */
const END_TYPES = new Set(['pointerup', 'mouseup', 'click']);
const TOUCH_TYPES = new Set(['touchstart', 'touchmove', 'touchend', 'touchcancel']);
/** What a press or a release makes besides pointer moves. A step of one kind never admits the other kind. */
const BUTTON_TYPES = {
  down: new Set(['pointerdown', 'mousedown', 'contextmenu']),
  up: new Set(['pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']),
};
const KEY_TYPES = { down: new Set(['keydown', 'keypress']), up: new Set(['keyup']) };
/** Events that one step makes only once. A second one is the Person's. */
const SINGLE_TYPES = new Set(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'keydown', 'keyup']);
const DRAG_TYPES = new Set(['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop']);
const TOLERANCE = 1.5;
/** From the Agent's pointer to each side of the hole in the blocker. A page can round the place. */
const HOLE_PX = 2;
/** Chrome's answer to a key can be under way for this long. */
const OTHER_KEY_MS = 500;
/** How long a permit waits for the Agent's key after that of a Person. */
const KEY_WAIT_MS = 250;
/** Event times and the clock are rounded, each in its own way. */
const CLOCK_MS = 0.2;
const DRAG_MARK = 'application/x-browser-pact-drag';

/** Whether a finger made this pointer, mouse or click event, and not a mouse. */
export function fromTouch(event: MouseEvent) {
  if (event instanceof PointerEvent) return event.pointerType === 'touch';
  return (event as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } }).sourceCapabilities?.firesTouchEvents === true;
}

function describe(target: EventTarget | null) {
  return target instanceof Element ? describeElement(target) : '';
}

function deepElementAt(x: number, y: number, skip: Element): Element | null {
  // The overlay is over the page now, and a shadow root names it too.
  const at = (root: DocumentOrShadowRoot) => root.elementsFromPoint(x, y).find((candidate) => candidate !== skip) ?? null;
  let element = at(document);
  for (let depth = 0; element && depth < 50; depth += 1) {
    const root = element.shadowRoot;
    const inner = root && at(root);
    if (!inner || inner === element) break;
    element = inner;
  }
  return element;
}

/** The linear part of the 2D transform from an element's own box to the viewport. */
function transformOf(element: Element) {
  let matrix = new DOMMatrix();
  for (let node: Element | null = element; node;) {
    const style = getComputedStyle(node);
    if (node === element || (style.display !== 'inline' && style.display !== 'contents')) {
      const parts = [
        style.rotate !== 'none' && `rotate(${style.rotate})`,
        style.scale !== 'none' && `scale(${style.scale.split(' ').slice(0, 2).join()})`,
        style.transform !== 'none' && style.transform,
      ].filter(Boolean).join(' ');
      // A rotation about another axis than z is not supported.
      try { if (parts) matrix = new DOMMatrix(parts).multiply(matrix); } catch { /* left as it is */ }
    }
    // The transform of an ancestor does not reach the top layer.
    if (node.matches(':modal, :popover-open, :fullscreen')) break;
    const root: Node = node.getRootNode();
    node = node.assignedSlot ?? node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return matrix;
}

/** Whether a point of the viewport is on a scrollbar or the border of an element, and not on what is inside. */
function besideContent(element: Element, x: number, y: number) {
  const view = document.scrollingElement;
  if (element === view || element === document.documentElement) return !!view && (x >= view.clientWidth || y >= view.clientHeight);
  if (!(element instanceof HTMLElement)) return false;
  const { offsetWidth, offsetHeight, clientLeft, clientTop, clientWidth, clientHeight } = element;
  // An inline element has no client area.
  if (!clientWidth || !clientHeight || (clientWidth === offsetWidth && clientHeight === offsetHeight)) return false;
  const rect = element.getBoundingClientRect();
  const { a, b, c, d } = transformOf(element);
  // Back from the viewport to the element's own box, from the middle of both. CSS zoom shows in the size of the bounding box.
  const across = (x - rect.left - rect.width / 2) * (Math.abs(a) * offsetWidth + Math.abs(c) * offsetHeight) / rect.width;
  const down = (y - rect.top - rect.height / 2) * (Math.abs(b) * offsetWidth + Math.abs(d) * offsetHeight) / rect.height;
  const left = (d * across - c * down) / (a * d - b * c) + offsetWidth / 2 - clientLeft;
  const top = (a * down - b * across) / (a * d - b * c) + offsetHeight / 2 - clientTop;
  return left < 0 || top < 0 || left >= clientWidth || top >= clientHeight;
}

/** Whether a press there and a move start Chrome's own drag, unless the page prevents it. */
function startsDrag(target: EventTarget | undefined) {
  for (let node = target; node instanceof Node; node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : undefined)) {
    if (!(node instanceof HTMLElement)) continue;
    const drag = getComputedStyle(node).getPropertyValue('-webkit-user-drag');
    if (drag === 'element') return true;
    if (drag === 'auto' && (node instanceof HTMLImageElement || (node instanceof HTMLAnchorElement && node.href))) return true;
  }
  return false;
}

/** Whether the page took this drag event as one that may drop here. */
function accepted({ defaultPrevented, dataTransfer }: DragEvent) {
  const { dropEffect = 'none', effectAllowed = 'none' } = dataTransfer ?? {};
  return defaultPrevented && dropEffect !== 'none'
    && (effectAllowed === 'all' || effectAllowed === 'uninitialized' || effectAllowed.toLowerCase().includes(dropEffect));
}

/**
 * Where a window is among all the frames of the tab, as Chrome has it, so no page can pretend another place. Frames in a
 * shadow tree are not in the list of their parent; each of them counts as -1.
 */
function placeOf(frame: Window) {
  const path: number[] = [];
  for (let at = frame; at !== at.parent; at = at.parent) {
    let index = at.parent.length - 1;
    while (index >= 0 && at.parent[index] !== at) index -= 1;
    path.push(index);
  }
  return path.join('.');
}

export function createGate(options: {
  host: Element;
  blocker: HTMLElement;
  overDock: (x: number, y: number) => boolean;
  reply: (id: number, result?: unknown) => void;
  claim: (nonce: string) => void;
  humanButton: () => void;
}) {
  const { host, blocker } = options;
  // A script injected after the document began loading may have missed input that came before it.
  const lateOverlay = document.readyState !== 'loading';
  let permit: (Permit & { from: number; until: number }) | undefined;
  const taken = new Set<string>();
  let armed = false;
  let saw = 0;
  let admitted = false;
  let refusedLate = false;
  let seenSinceArm = 0;
  let clicked = false;
  let pressTarget: string | undefined;
  let releaseTarget: string | undefined;
  let humanButtons = 0;
  /** The Agent's press on something that can be dragged, until a drag starts. */
  let dragPress: Event | undefined;
  /** The Agent's last press, and whether Chrome itself, not only the page, follows the mouse from it. */
  let press: { path: EventTarget[]; pointerId: number; down?: Event; selects?: Event; followed: boolean; ended: Set<string> } | undefined;
  /** The last place of the Agent's native drag here, until its drop. The Person's mouse can move that drag too. */
  let dragAt: { event: DragEvent; agent: boolean } | undefined;
  /** The place of the Agent's last step of a native drag here. */
  let dragPoint: { x?: number; y?: number } | undefined;
  let agentButtonDown = false;
  let dragSecret: string | undefined;
  let marked: Element | null = null;
  let lastClickTarget: EventTarget | null = null;
  let pressOrigin: { x: number; y: number } | undefined;

  function near(value: number, expected: number | undefined) {
    return expected === undefined || Math.abs(value - expected) <= TOLERANCE;
  }

  /** Whether each point is where a finger of the touch step is. */
  function touches(points: { clientX: number; clientY: number }[], active: Permit) {
    return points.every(({ clientX, clientY }) =>
      (active.touches ?? [{ x: active.x, y: active.y }]).some(({ x, y }) => near(clientX, x) && near(clientY, y)));
  }

  function atDragPoint(event: DragEvent) {
    return !!dragPoint && near(event.clientX, dragPoint.x) && near(event.clientY, dragPoint.y);
  }

  /**
   * Whether Chrome follows the mouse for what the Agent pressed: a captured pointer, a slider, a selection, a scrollbar
   * or a handle to resize. It stops at the first move without a button, which can only be the Person's.
   */
  function followed() {
    if (!press || press.followed) return !!press;
    const { path: [target], path, pointerId, down, selects } = press;
    if (path.some((node) => node instanceof Element && node.hasPointerCapture(pointerId))) press.followed = true;
    else if (selects && !selects.defaultPrevented) press.followed = true;
    else if (down instanceof MouseEvent && !down.defaultPrevented && target instanceof Element) {
      // A scrollbar lies outside the client area, which for the root is the viewport.
      const [x, y] = target === document.documentElement ? [down.clientX, down.clientY] : [down.offsetX, down.offsetY];
      press.followed = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        || getComputedStyle(target).resize !== 'none'
        || (target.clientWidth > 0 && (x >= target.clientWidth || y >= target.clientHeight));
    }
    return press.followed;
  }

  function matches(event: Event, active: Permit) {
    if (MOUSE_TYPES.has(event.type) && event instanceof MouseEvent) {
      // A tap also makes pointer, mouse and click events.
      if (active.kind === 'touch') return fromTouch(event) && touches([event], active);
      if ((active.kind !== 'mouse' && active.kind !== 'drag') || !near(event.clientX, active.x) || !near(event.clientY, active.y)) return false;
      if (!BUTTON_TYPES.down.has(event.type) && !BUTTON_TYPES.up.has(event.type)) return true;
      if (active.kind === 'mouse' && active.press === undefined) return true;
      return (active.press === 'down' || active.press === 'up') && BUTTON_TYPES[active.press].has(event.type)
        && (active.button === undefined || event.button === active.button);
    }
    if (event.type === 'wheel' && event instanceof MouseEvent) {
      return active.kind === 'wheel' && near(event.clientX, active.x) && near(event.clientY, active.y);
    }
    if (event instanceof KeyboardEvent) {
      // The same key means something else with Control.
      const modifiers = (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
      return active.kind === 'key' && KEY_TYPES[active.press === 'up' ? 'up' : 'down'].has(event.type)
        && (active.key === undefined || event.key === active.key) && (active.modifiers === undefined || modifiers === active.modifiers);
    }
    if (event.type === 'beforeinput') return active.kind === 'text' || active.kind === 'key';
    if (TOUCH_TYPES.has(event.type) && event instanceof TouchEvent) {
      return active.kind === 'touch' && touches(Array.from(event.changedTouches), active);
    }
    return false;
  }

  /** A busy page can handle an input long after Chrome took it, so a permit covers the time it was taken. */
  function inTime(event: Event, active: Permit & { from: number; until: number }) {
    // A key's text event is stamped when the page makes it, not when the key was pressed.
    if (event.type === 'beforeinput' && active.kind === 'key') return admitted;
    return event.timeStamp >= active.from - CLOCK_MS && event.timeStamp <= active.until;
  }

  function human(event: Event) {
    return event.type === 'mousedown' || event.type === 'mouseup' || event.type === 'pointerdown' || event.type === 'pointerup';
  }

  /** Notes what the Person does with a button while the Agent holds one, also on the Dock. */
  function notePerson(event: Event) {
    if (!agentButtonDown) return;
    if (!human(event)) return;
    // The page may be too busy to report it when the worker asks.
    if (!humanButtons) options.humanButton();
    humanButtons += 1;
  }

  function refuse(event: Event) {
    if (event instanceof KeyboardEvent) otherKeyAt = performance.now();
    notePerson(event);
    return false;
  }

  /**
   * On macOS Chrome ends a press on a native list itself while the list opens. The page gets a release and the click
   * with the time of the press, and later the Agent's own release without a click.
   */
  function endsPress(event: Event) {
    return !!press?.down && END_TYPES.has(event.type) && event.timeStamp === press.down.timeStamp
      && event.composedPath()[0] === press.path[0] && !press.ended.has(event.type);
  }

  function isAgentInput(event: Event) {
    if (endsPress(event)) return true;
    if (!permit || !inTime(event, permit)) return false;
    if (matches(event, permit)) return true;
    if (!(event instanceof MouseEvent)) return false;
    if (permit.kind === 'key') return event.type === 'click' && event.detail === 0;
    return false;
  }

  /** Notes that input arrived. Without any, Chrome dropped it, most likely because of a dialog. */
  function noteSeen(event: Event) {
    if (!HOVER_TYPES.has(event.type)) seenSinceArm += 1;
  }

  /** Called for every trusted input event the shield sees. Returns true when the event is admitted. */
  function admits(event: Event): boolean {
    noteSeen(event);
    if (DRAG_TYPES.has(event.type) && event instanceof DragEvent) {
      if (event.type === 'dragstart') dragPress = undefined;
      const marked = dragSecret !== undefined && Array.from(event.dataTransfer?.types ?? []).includes(DRAG_MARK);
      if (event.type === 'drop') {
        // Only the Agent's own drop, once, carrying this burst's secret.
        if (marked && event.dataTransfer?.getData(DRAG_MARK) === dragSecret) { dragSecret = undefined; dragAt = undefined; return true; }
        return false;
      }
      if (event.type === 'dragstart') return agentButtonDown && pressOrigin !== undefined && near(event.clientX, pressOrigin.x) && near(event.clientY, pressOrigin.y);
      if (marked && event.type !== 'dragleave') dragAt = { event, agent: atDragPoint(event) };
      return marked;
    }
    if (endsPress(event)) {
      press!.ended.add(event.type);
      if (event.type === 'click') lastClickTarget = event.target;
      return true;
    }
    if (!permit || !inTime(event, permit)) {
      if (permit && event.timeStamp > permit.until && matches(event, permit)) refusedLate = true;
      return refuse(event);
    }
    saw += 1;
    if (!matches(event, permit)) {
      // Keyboard clicks (detail 0) and the click a label forwards to its control follow the Agent's own click.
      if (event.type === 'click') {
        const target = event.target;
        const forwarded = lastClickTarget instanceof HTMLLabelElement && target instanceof HTMLInputElement
          && Array.from(target.labels ?? []).includes(lastClickTarget);
        if ((event as MouseEvent).detail === 0 || forwarded) return true;
      }
      return refuse(event);
    }
    if (permit.press && SINGLE_TYPES.has(event.type)) {
      if (taken.has(event.type)) return refuse(event);
      taken.add(event.type);
    }
    admitted = true;
    // The text of the key comes right after it.
    if (endAwaited) setTimeout(() => endAwaited?.());
    if (event instanceof PointerEvent && event.type === 'pointerdown') {
      press = { path: event.composedPath(), pointerId: event.pointerId, followed: false, ended: new Set() };
      // A move of the Person can take the pointer away again before the worker asks.
      setTimeout(followed);
    }
    if (event.type === 'mousedown') {
      if (press) press.down = event;
      agentButtonDown = true;
      // Chrome makes no click of a press on a scrollbar.
      const [target] = event.composedPath();
      const { clientX, clientY } = event as MouseEvent;
      pressTarget = target instanceof Element && besideContent(target, clientX, clientY) ? undefined : describe(event.target);
      dragPress = startsDrag(event.composedPath()[0]) ? event : undefined;
      pressOrigin = { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY };
    }
    if (event.type === 'mouseup') { agentButtonDown = false; releaseTarget = describe(event.target); }
    if (event.type === 'click' && (event as MouseEvent).detail > 0) { clicked = true; lastClickTarget = event.target; }
    return true;
  }

  function content(element: HTMLIFrameElement | HTMLFrameElement): Box {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const { offsetWidth, offsetHeight } = element;
    const left = element.clientLeft + parseFloat(style.paddingLeft || '0');
    const top = element.clientTop + parseFloat(style.paddingTop || '0');
    const width = element.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
    const height = element.clientHeight - parseFloat(style.paddingTop || '0') - parseFloat(style.paddingBottom || '0');
    // The middle of the bounding box is the middle of the element, however it is turned.
    const { a, b, c, d } = transformOf(element);
    // Whatever else scales the element, such as CSS zoom, shows in the size of the bounding box.
    const scaleX = rect.width / (Math.abs(a) * offsetWidth + Math.abs(c) * offsetHeight) || 1;
    const scaleY = rect.height / (Math.abs(b) * offsetWidth + Math.abs(d) * offsetHeight) || 1;
    const at = (x: number, y: number) => {
      const dx = x - offsetWidth / 2;
      const dy = y - offsetHeight / 2;
      return {
        x: rect.left + rect.width / 2 + scaleX * (a * dx + c * dy),
        y: rect.top + rect.height / 2 + scaleY * (b * dx + d * dy),
      };
    };
    return { width, height, quad: [at(left, top), at(left + width, top), at(left + width, top + height), at(left, top + height)] };
  }

  function frameResult(element: HTMLIFrameElement | HTMLFrameElement): HitResult {
    let nonce: string = crypto.randomUUID();
    const sameOrigin = !!element.contentDocument;
    const frame = element.contentWindow;
    try {
      if (sameOrigin) {
        // The overlay's own function in that frame. Scripts of the page have another world and cannot see it.
        const claim = (frame as unknown as Record<string, unknown> | null)?.[CLAIM_KEY];
        if (typeof claim === 'function') claim(nonce);
      } else if (frame) {
        frame.postMessage({ [CLAIM_KEY]: nonce }, '*');
        // Only the frame in this place can answer, so a page that read the message cannot use it for another.
        nonce += `:${placeOf(frame)}`;
      }
    } catch { /* the frame may be gone */ }
    return { kind: 'frame', nonce, box: content(element), sameOrigin };
  }

  function hit(x: number, y: number): HitResult {
    // Chrome sends this input to the Dock, whatever lies under it. The permit must be here, so that the
    // Dock knows the Agent's input and refuses it.
    if (options.overDock(x, y)) return { kind: 'page', tag: host.localName, interactive: true };
    const element = deepElementAt(x, y, host);
    if (!element) return { kind: 'none' };
    if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) return frameResult(element);
    return { kind: 'page', tag: element.localName, interactive: !INPUT_NOT_JUDGED.test(element.localName) && !besideContent(element, x, y) };
  }

  function focusOwner(): HitResult {
    let element = document.activeElement;
    for (let depth = 0; element && depth < 50; depth += 1) {
      const inner = element.shadowRoot?.activeElement;
      if (!inner || inner === element) break;
      element = inner;
    }
    if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) {
      if (element.contentDocument?.activeElement && element.contentDocument.activeElement !== element.contentDocument.body) {
        // Same-origin content: the child document answers for itself; ask it to claim.
      }
      return frameResult(element);
    }
    // Keys on a picker are taken by Chrome's own popup and cannot be judged.
    const picker = element instanceof HTMLSelectElement || (element instanceof HTMLInputElement
      && (['date', 'time', 'color', 'datetime-local', 'month', 'week'].includes(element.type) || element.hasAttribute('list')));
    return { kind: 'page', tag: element?.localName ?? 'body', interactive: !picker };
  }

  function report(): PermitReport {
    const current = permit;
    const canDrag = !!dragPress && !dragPress.defaultPrevented;
    const judged = !!current && (current.kind === 'mouse' && current.press === 'down' ? true : current.kind === 'key');
    return {
      saw, seenSinceArm, pressed: taken.has('pointerdown') || taken.has('mousedown'), refusedLate: refusedLate && !admitted, clicked: clicked || !!press?.ended.has('click'), pressTarget, releaseTarget, humanButtons, lateOverlay,
      canDrag, followed: followed(), dropMissing: !!dragAt && (!dragAt.agent || dragAt.event.type === 'dragenter' || accepted(dragAt.event)),
      judged: judged && !!current,
    };
  }

  /** When a key that is not the Agent's was seen last. */
  let otherKeyAt = -Infinity;
  /** Ends a permit whose key has not come yet. */
  let endAwaited: (() => void) | undefined;

  /**
   * Chrome takes its answer to a Person's key for the answer to the Agent's when both are under way. Then the worker ends
   * the permit before the page has got the Agent's key, which would be lost. So the permit first waits for that key.
   */
  function awaitKey(end: () => void) {
    if (permit?.kind !== 'key' || admitted || refusedLate || performance.now() - otherKeyAt > OTHER_KEY_MS) { end(); return; }
    const timer = setTimeout(() => endAwaited?.(), KEY_WAIT_MS);
    endAwaited = () => { clearTimeout(timer); endAwaited = undefined; end(); };
  }

  /** The last places of the Agent's pointer in this document, the newest first. */
  let places: { x: number; y: number }[] = [];
  /**
   * Whether a mouse event of an action is at one of them. A busy page can handle a move of the Agent when its permit has
   * ended. The Shield refuses that move, but it is not the Person's mouse.
   */
  function atAgentPlace(event: Event) {
    return armed && event instanceof MouseEvent && places.some(({ x, y }) => near(event.clientX, x) && near(event.clientY, y));
  }

  /** Where the Agent's pointer is, in the top document. */
  let agentPoint: AgentPoint | undefined;

  /**
   * A blocker that is up takes every press in the page and its frames, whatever the page does. During an action it has
   * a hole at the Agent's pointer: a page can ask at any time what is there, as one does that sorts a list during a
   * drag. Only the listeners keep the Person's input off that spot.
   */
  function cover(covered: boolean) {
    const { x, y } = agentPoint ?? {};
    blocker.style.clipPath = armed && x !== undefined && y !== undefined
      ? `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0ZM${x - HOLE_PX} ${y - HOLE_PX}h${2 * HOLE_PX}v${2 * HOLE_PX}h${-2 * HOLE_PX}Z")` : '';
    blocker.style.pointerEvents = covered ? '' : 'none';
    blocker.style.visibility = covered ? '' : 'hidden';
  }

  function handle(message: GateRequest) {
    switch (message.type) {
      case 'gate-cover':
        // An action that has ended leaves the blocker up.
        if (armed) cover(message.covered);
        if (message.paint) void nextPaint().then((painted) => options.reply(message.id, { painted }));
        else options.reply(message.id, { painted: true });
        break;
      case 'gate-arm':
        if (!message.inert) endAwaited?.();
        armed = message.inert;
        cover(!message.inert || !!message.covered);
        if (!message.inert) { agentButtonDown = false; dragSecret = undefined; permit = undefined; press = undefined; dragPress = undefined; dragAt = undefined; dragPoint = undefined; }
        else seenSinceArm = 0;
        if (message.inert && message.paint) void nextPaint().then(() => options.reply(message.id));
        else options.reply(message.id);
        break;
      case 'gate-hit': options.reply(message.id, hit(message.x, message.y)); break;
      case 'gate-focus': options.reply(message.id, focusOwner()); break;
      case 'gate-permit':
        permit = { ...message.permit, from: performance.now(), until: performance.now() + message.permit.lifetimeMs };
        if (message.permit.kind === 'drag') dragPoint = { x: message.permit.x, y: message.permit.y };
        if (message.permit.kind === 'mouse' && message.permit.x !== undefined && message.permit.y !== undefined) places = [{ x: message.permit.x, y: message.permit.y }, ...places.slice(0, 4)];
        taken.clear();
        saw = 0; seenSinceArm = 0; admitted = false; refusedLate = false; clicked = false;
        if (message.permit.press === 'down') { humanButtons = 0; press = undefined; dragPress = undefined; pressTarget = undefined; releaseTarget = undefined; }
        if (message.permit.secret) dragSecret = message.permit.secret;
        else if (message.permit.kind !== 'drag' && !agentButtonDown) pressOrigin = undefined;
        options.reply(message.id);
        break;
      case 'gate-revoke': {
        endAwaited?.();
        awaitKey(() => {
          const result = report();
          permit = undefined;
          options.reply(message.id, result);
        });
        break;
      }
      case 'gate-lapse': if (permit) permit.until = Math.min(permit.until, performance.now()); break;
      case 'gate-reset': seenSinceArm = 0; options.reply(message.id); break;
      case 'gate-seen': options.reply(message.id, { seenSinceArm, lateOverlay }); break;
      case 'gate-wait': setTimeout(() => options.reply(message.id), message.ms); break;
      case 'gate-mark': {
        marked = findFocusedElement(document);
        options.reply(message.id, { marked: !!marked });
        break;
      }
      case 'gate-check': {
        const check = marked ? checkTypingFocus(document, marked) : { ok: true, description: 'nothing' };
        options.reply(message.id, check);
        break;
      }
    }
  }

  Object.assign(window, { [CLAIM_KEY]: options.claim });
  listen<MessageEvent>(window, 'message', (event) => {
    if (event.source !== window.parent || event.source === window) return;
    const data: unknown = event.data;
    const nonce = data && typeof data === 'object' ? (data as Record<string, unknown>)[CLAIM_KEY] : undefined;
    if (typeof nonce !== 'string') return;
    event.stopImmediatePropagation();
    options.claim(`${nonce}:${placeOf(window)}`);
  }, { capture: true });

  listen(window, 'gotpointercapture', () => { if (press) press.followed = true; }, { capture: true });
  listen(window, 'selectstart', (event) => { if (press && event.isTrusted) press.selects = event; }, { capture: true });

  return {
    setAgentPoint(point: AgentPoint) { agentPoint = point; },
    admits, handle, isAgentInput, atAgentPlace, notePerson, noteSeen,
    get armed() { return armed; },
    get touching() { return permit?.kind === 'touch'; },
    lateOverlay,
    release() { endAwaited?.(); armed = false; permit = undefined; agentButtonDown = false; dragSecret = undefined; },
  };
}
