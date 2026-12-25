import { springStep } from './agent-field-math.ts';
import type { DockState } from './dock.ts';
import type { CursorUpdate } from './overlay-messages.ts';
import { pageFocus } from './page-focus.ts';
import { listen } from './kept-listeners.ts';

type Point = Pick<CursorUpdate, 'x' | 'y'>;
type Control = DockState['control'] | undefined;

export function createAgentCursor() {
  const element = document.createElement('div');
  element.className = 'cursor';
  element.dataset.testid = 'agent-cursor';
  element.hidden = true;
  element.setAttribute('aria-hidden', 'true');
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrow.setAttribute('viewBox', '0 0 23 27');
  const shape = document.createElementNS(arrow.namespaceURI, 'path');
  shape.setAttribute('d', 'M1 1L21 15L12 16L9 24Z');
  arrow.append(shape);
  const label = document.createElement('span');
  label.dataset.testid = 'agent-label';
  label.hidden = true;
  element.append(arrow, label);

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let control: Control;
  let shown = true;
  let front = false;
  let target: Point | undefined;
  let position: Point | undefined;
  let velocity = { x: 0, y: 0 };
  let lastStep = 0;
  let frame: number | undefined;
  let labelTimer: number | undefined;

  const visible = () => shown && document.visibilityState === 'visible';
  const driving = () => control === 'AGENT_CONTROL';

  function place() {
    if (position) element.style.transform = `translate(${position.x}px, ${position.y}px)`;
  }

  function rest() {
    position = target;
    velocity = { x: 0, y: 0 };
    place();
    element.classList.toggle('idle', driving() && front && !reduced.matches && visible());
  }

  function step(time: number) {
    frame = undefined;
    if (!target || !position) return;
    const dt = Math.max(0, (time - lastStep) / 1000);
    lastStep = time;
    const x = springStep({ position: position.x, velocity: velocity.x }, target.x, dt);
    const y = springStep({ position: position.y, velocity: velocity.y }, target.y, dt);
    position = { x: x.position, y: y.position };
    velocity = { x: x.velocity, y: y.velocity };
    if (Math.hypot(target.x - position.x, target.y - position.y) < 0.15 && Math.hypot(x.velocity, y.velocity) < 2) {
      rest();
    } else {
      place();
      frame = requestAnimationFrame(step);
    }
  }

  function sync() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    element.classList.remove('idle');
    element.hidden = !position || !visible() || (!driving() && control !== 'AGENT_PAUSED');
    if (driving() && visible() && target) {
      if (reduced.matches || position === target) rest();
      else {
        lastStep = performance.now();
        frame = requestAnimationFrame(step);
      }
    }
  }

  function showLabel(text?: string) {
    clearTimeout(labelTimer);
    label.classList.remove('fading');
    label.hidden = !text;
    label.textContent = text?.slice(0, 60) ?? '';
    if (text) {
      if (!position && driving()) {
        const focused = pageFocus();
        const rect = focused?.getBoundingClientRect();
        const point = focused !== document.body && rect?.width && rect.height
          ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          : { x: innerWidth / 2, y: innerHeight / 2 };
        target = position = {
          x: Math.max(0, Math.min(innerWidth - 1, point.x)),
          y: Math.max(0, Math.min(innerHeight - 1, point.y)),
        };
        place();
        sync();
      }
      labelTimer = window.setTimeout(() => label.classList.add('fading'), 2600);
    }
  }

  listen(document, 'visibilitychange', sync);
  reduced.addEventListener('change', sync);

  return {
    element,
    setControl(next: Control) {
      if (control === next) return;
      control = next;
      if (!driving() && control !== 'AGENT_PAUSED') {
        target = position = undefined;
        velocity = { x: 0, y: 0 };
        showLabel();
      }
      sync();
    },
    /** The idle cursor moves only where a Person may be looking. */
    setFront(value: boolean) {
      if (front === value) return;
      front = value;
      if (frame === undefined) sync();
    },
    setVisible(value: boolean) {
      shown = value;
      sync();
    },
    move({ x, y }: CursorUpdate) {
      if (!driving() || !Number.isFinite(x) || !Number.isFinite(y)) return;
      if (target?.x === x && target.y === y) return;
      target = { x, y };
      position ??= target;
      place();
      if (frame === undefined) sync();
    },
    showLabel,
  };
}

export const cursorStyles = `
  .cursor {
    position: absolute;
    top: 0;
    left: 0;
    width: 23px;
    height: 27px;
    pointer-events: none;
    color: #fff;
  }
  .cursor svg {
    display: block;
    width: 100%;
    height: 100%;
    fill: #e8324f;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linejoin: round;
    filter: drop-shadow(0 1px 3px #0008);
  }
  .cursor.idle svg { animation: cursor-bob 1.8s ease-in-out infinite; }
  @keyframes cursor-bob {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-2.5px); }
  }
  .cursor span {
    position: absolute;
    top: 19px;
    left: 17px;
    padding: 3px 7px;
    border-radius: 5px;
    background: #27262d;
    color: #fff;
    font: 12px/1.3 system-ui, sans-serif;
    white-space: nowrap;
    transition: opacity 180ms ease;
  }
  .cursor span.fading { opacity: 0; }
  @media (prefers-reduced-motion: reduce) {
    .cursor.idle svg { animation: none; }
    .cursor span { transition: none; }
  }
`;
