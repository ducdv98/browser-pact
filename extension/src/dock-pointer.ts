import type { AgentPoint, DockPointer } from './overlay-messages.ts';

interface Point { x: number; y: number }

const TOLERANCE = 1.5;
const BOUNDARY = /^(pointer|mouse)(over|out|enter|leave)$/;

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
  /** When the Person's mouse was seen last (ms since 1970). */
  let lastAt = 0;
  let agent: Point | undefined;
  /** Where the Agent's pointer is until its next step reaches Chrome. */
  let agentBefore: Point | undefined;
  let over = false;
  let pressed: Element | null = null;
  let reported: DockPointer = { over: false, pressed: false };

  function report() {
    const now = { over, pressed: pressed !== null };
    if (now.over === reported.over && now.pressed === reported.pressed) return;
    reported = now;
    options.report(now);
  }

  /**
   * Whether the event is at the place of the Agent's pointer and can be its. Chrome also sends an event for what comes
   * or goes under the pointer where it was last, long after the Agent's action. Other events are the Person's then.
   */
  function atAgentPoint(event: Event, acting: boolean) {
    if (!(event instanceof MouseEvent)) return false;
    const boundary = BOUNDARY.test(event.type);
    const at = (point: Point | undefined) => point !== undefined
      && Math.abs(event.clientX - point.x) <= TOLERANCE && Math.abs(event.clientY - point.y) <= TOLERANCE;
    return ((acting || boundary) && at(agent)) || (boundary && at(agentBefore));
  }

  /** Looks again after the Dock moved or changed under a mouse that did not. */
  function refresh() {
    over = last !== undefined && options.overDock(last.x, last.y);
    report();
  }

  return {
    refresh,
    atAgentPoint,
    /** The Agent's pointer is going there. */
    setAgentPoint(point: AgentPoint) {
      agentBefore = agent;
      agent = point;
    },
    /** The Person's mouse was in a frame of the page at that time. */
    leave(at: number) {
      if (at < lastAt) return;
      last = undefined;
      refresh();
    },
    /** The document no longer has a Dock or a worker to tell. */
    reset() {
      agent = agentBefore = undefined;
      over = false;
      pressed = null;
      reported = { over: false, pressed: false };
    },
    /** Takes a trusted mouse event that is not the Agent's. */
    track(event: MouseEvent, acting: boolean) {
      // The pointer is where the Person has it now.
      if (event.type === 'pointermove' && !acting) agent = agentBefore = undefined;
      lastAt = performance.timeOrigin + event.timeStamp;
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
