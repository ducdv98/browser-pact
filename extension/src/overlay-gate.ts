import { checkTypingFocus, describeElement, findFocusedElement } from '../../shared/focus.ts';
import { CLAIM_KEY } from './overlay-messages.ts';
import type { Box, GateRequest, HitResult, Permit, PermitReport } from './overlay-messages.ts';

const INPUT_NOT_JUDGED = /^(iframe|frame|embed|object|fencedframe|portal)$/;
const MOUSE_TYPES = new Set([
  'pointerdown', 'pointerup', 'pointermove', 'pointerrawupdate', 'pointercancel', 'pointerover', 'pointerout',
  'pointerenter', 'pointerleave', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter',
  'mouseleave', 'click', 'auxclick', 'dblclick', 'contextmenu',
]);
const KEY_TYPES = new Set(['keydown', 'keypress', 'keyup']);
const DRAG_TYPES = new Set(['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop']);
const TOLERANCE = 1.5;

function describe(target: EventTarget | null) {
  return target instanceof Element ? describeElement(target) : '';
}

function deepElementAt(x: number, y: number, skip: Element): Element | null {
  let element = document.elementsFromPoint(x, y).find((candidate) => candidate !== skip) ?? null;
  for (let depth = 0; element && depth < 50; depth += 1) {
    const root = element.shadowRoot;
    const inner = root?.elementsFromPoint(x, y)[0];
    if (!inner || inner === element) break;
    element = inner;
  }
  return element;
}

export function createGate(options: {
  host: Element;
  blocker: HTMLElement;
  reply: (id: number, result?: unknown) => void;
  claim: (nonce: string) => void;
}) {
  const { host, blocker } = options;
  // A script injected after the document began loading may have missed input that came before it.
  const lateOverlay = document.readyState !== 'loading';
  let permit: (Permit & { until: number }) | undefined;
  let saw = 0;
  let seenSinceArm = 0;
  let clicked = false;
  let pressTarget: string | undefined;
  let releaseTarget: string | undefined;
  let humanButtons = 0;
  let agentButtonDown = false;
  let dragSecret: string | undefined;
  let marked: Element | null = null;
  let lastClickTarget: EventTarget | null = null;
  const claims = new Map<string, Element>();

  function near(value: number, expected: number | undefined) {
    return expected === undefined || Math.abs(value - expected) <= TOLERANCE;
  }

  function matches(event: Event, active: Permit) {
    if (MOUSE_TYPES.has(event.type) && event instanceof MouseEvent) {
      return (active.kind === 'mouse' || active.kind === 'drag') && near(event.clientX, active.x) && near(event.clientY, active.y);
    }
    if (event.type === 'wheel' && event instanceof MouseEvent) {
      return active.kind === 'wheel' && near(event.clientX, active.x) && near(event.clientY, active.y);
    }
    if (KEY_TYPES.has(event.type) && event instanceof KeyboardEvent) return active.kind === 'key' && (active.key === undefined || event.key === active.key);
    if (event.type === 'beforeinput') return active.kind === 'text' || active.kind === 'key';
    if (event.type.startsWith('touch') && event instanceof TouchEvent) {
      const touch = event.changedTouches[0];
      return active.kind === 'touch' && (!touch || (near(touch.clientX, active.x) && near(touch.clientY, active.y)));
    }
    return false;
  }

  function human(event: Event) {
    return event.type === 'mousedown' || event.type === 'mouseup' || event.type === 'pointerdown' || event.type === 'pointerup';
  }

  /** Called for every trusted input event the shield sees. Returns true when the event is admitted. */
  function admits(event: Event): boolean {
    seenSinceArm += 1;
    if (DRAG_TYPES.has(event.type) && event instanceof DragEvent) {
      if (event.type !== 'drop') return false;
      const carried = dragSecret !== undefined && event.dataTransfer?.getData('application/x-browser-pact-drag') === dragSecret;
      if (carried) { dragSecret = undefined; return true; }
      return false;
    }
    if (!permit || performance.now() > permit.until) {
      if (agentButtonDown && human(event)) humanButtons += 1;
      return false;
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
      if (agentButtonDown && human(event)) humanButtons += 1;
      return false;
    }
    if (event.type === 'mousedown') { agentButtonDown = true; pressTarget = describe(event.target); }
    if (event.type === 'mouseup') { agentButtonDown = false; releaseTarget = describe(event.target); }
    if (event.type === 'click' && (event as MouseEvent).detail > 0) { clicked = true; lastClickTarget = event.target; }
    return true;
  }

  function content(element: HTMLIFrameElement | HTMLFrameElement): Box {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const scaleX = element.offsetWidth ? rect.width / element.offsetWidth : 1;
    const scaleY = element.offsetHeight ? rect.height / element.offsetHeight : 1;
    const left = rect.left + (element.clientLeft + parseFloat(style.paddingLeft || '0')) * scaleX;
    const top = rect.top + (element.clientTop + parseFloat(style.paddingTop || '0')) * scaleY;
    const width = element.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
    const height = element.clientHeight - parseFloat(style.paddingTop || '0') - parseFloat(style.paddingBottom || '0');
    const w = width * scaleX;
    const h = height * scaleY;
    return {
      width, height,
      quad: [{ x: left, y: top }, { x: left + w, y: top }, { x: left + w, y: top + h }, { x: left, y: top + h }],
    };
  }

  function frameResult(element: HTMLIFrameElement | HTMLFrameElement): HitResult {
    const nonce = crypto.randomUUID();
    claims.set(nonce, element);
    try { element.contentWindow?.postMessage({ [CLAIM_KEY]: nonce }, '*'); } catch { /* the frame may be gone */ }
    return { kind: 'frame', nonce, box: content(element) };
  }

  function hit(x: number, y: number): HitResult {
    const element = deepElementAt(x, y, host);
    if (!element) return { kind: 'none' };
    if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) return frameResult(element);
    return { kind: 'page', tag: element.localName, interactive: !INPUT_NOT_JUDGED.test(element.localName) };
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
    return { kind: 'page', tag: element?.localName ?? 'body', interactive: true };
  }

  function report(): PermitReport {
    const current = permit;
    const judged = !!current && (current.kind === 'mouse' && current.press === 'down' ? true : current.kind === 'key');
    return {
      saw, seenSinceArm, clicked, pressTarget, releaseTarget, humanButtons, lateOverlay,
      judged: judged && !!current,
    };
  }

  const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

  function handle(message: GateRequest) {
    switch (message.type) {
      case 'gate-arm':
        blocker.style.pointerEvents = message.inert ? 'none' : '';
        blocker.style.visibility = message.inert ? 'hidden' : '';
        if (!message.inert) { agentButtonDown = false; dragSecret = undefined; permit = undefined; }
        else seenSinceArm = 0;
        if (message.inert && message.paint) void paint().then(() => options.reply(message.id));
        else options.reply(message.id);
        break;
      case 'gate-hit': options.reply(message.id, hit(message.x, message.y)); break;
      case 'gate-focus': options.reply(message.id, focusOwner()); break;
      case 'gate-permit':
        permit = { ...message.permit, until: performance.now() + message.permit.lifetimeMs };
        saw = 0; clicked = false;
        if (message.permit.press === 'down') { humanButtons = 0; pressTarget = undefined; releaseTarget = undefined; }
        if (message.permit.secret) dragSecret = message.permit.secret;
        options.reply(message.id);
        break;
      case 'gate-revoke': {
        const result = report();
        permit = undefined;
        options.reply(message.id, result);
        break;
      }
      case 'gate-reset': seenSinceArm = 0; options.reply(message.id); break;
      case 'gate-seen': options.reply(message.id, { seenSinceArm, lateOverlay }); break;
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
      default: break;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.source === window) return;
    const data: unknown = event.data;
    const nonce = data && typeof data === 'object' ? (data as Record<string, unknown>)[CLAIM_KEY] : undefined;
    if (typeof nonce === 'string') options.claim(nonce);
  });

  return {
    admits, handle,
    lateOverlay,
    release() { permit = undefined; agentButtonDown = false; dragSecret = undefined; },
  };
}
