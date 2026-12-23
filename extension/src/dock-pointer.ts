import type { AgentPoint, DockPointer } from './overlay-messages.ts';

interface Point { x: number; y: number }

const TOLERANCE = 1.5;
/** A Person who types does not click. Their key could pass for the Agent's if the gate stayed open around its permit. */
const TYPING_MS = 1_000;

/**
 * Follows the Person's mouse over the Dock, so that the worker keeps Chrome's input gate open for it while an action
 * runs. Only trusted input that is not the Agent's counts, and only its place: a page can capture the mouse, and then
 * its own element is the target of a press on the Dock.
 */
export function createDockPointer(options: {
  overDock: (x: number, y: number) => boolean;
  buttonAt: (x: number, y: number) => Element | null;
  /** The Person let go of a button that they had pressed. Comes after the click, if there is one. */
  released: (button: Element) => void;
  report: (pointer: DockPointer) => void;
}) {
  let last: Point | undefined;
  let agent: Point | undefined;
  let over = false;
  let pressed: Element | null = null;
  let typing: number | undefined;
  let reported: DockPointer = { over: false, pressed: false };

  function report() {
    const now = { over: over && typing === undefined, pressed: pressed !== null };
    if (now.over === reported.over && now.pressed === reported.pressed) return;
    reported = now;
    options.report(now);
  }

  function atAgentPoint(event: Event) {
    return agent !== undefined && event instanceof MouseEvent
      && Math.abs(event.clientX - agent.x) <= TOLERANCE && Math.abs(event.clientY - agent.y) <= TOLERANCE;
  }

  /** Looks again after the Dock moved or changed under a mouse that did not. */
  function refresh() {
    over = last !== undefined && options.overDock(last.x, last.y);
    report();
  }

  return {
    refresh,
    atAgentPoint,
    /** The Agent's pointer is going there, or its action has ended. */
    setAgentPoint(point?: AgentPoint) { agent = point; },
    /** The document no longer has a Dock or a worker to tell. */
    reset() {
      agent = undefined;
      clearTimeout(typing);
      typing = undefined;
      over = false;
      pressed = null;
      reported = { over: false, pressed: false };
    },
    /** The Person used a key. */
    typed() {
      clearTimeout(typing);
      typing = window.setTimeout(() => { typing = undefined; report(); }, TYPING_MS);
      report();
    },
    /** Takes a trusted mouse event that is not the Agent's. */
    track(event: MouseEvent) {
      if (atAgentPoint(event)) return;
      if (document.pointerLockElement) {
        // A locked pointer has no place of its own.
        last = undefined;
        pressed = null;
        refresh();
        return;
      }
      const { clientX: x, clientY: y } = event;
      switch (event.type) {
        case 'pointermove':
        case 'pointerdown':
          last = { x, y };
          if (event.type === 'pointermove' && !(event.buttons & 1)) pressed = null;
          refresh();
          break;
        case 'pointerout':
          // It may go to a frame, whose moves do not come here. Without a target it left the window.
          last = event.relatedTarget ? { x, y } : undefined;
          refresh();
          break;
        case 'mousedown':
          if (event.button !== 0) break;
          pressed = options.overDock(x, y) ? options.buttonAt(x, y) : null;
          report();
          break;
        case 'mouseup': {
          if (event.button !== 0 || !pressed) break;
          const button = options.buttonAt(x, y) === pressed ? pressed : null;
          // A click of this release comes in the same task, and the Shield must still be up for it.
          pressed = null;
          setTimeout(() => {
            if (button) options.released(button);
            report();
          });
          break;
        }
      }
    },
  };
}
