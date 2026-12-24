import type { AgentPoint, DockPointer } from './overlay-messages.ts';

interface Point { x: number; y: number }

const TOLERANCE = 1.5;
/** How many places of the Agent's pointer count as its own. */
const AGENT_POINTS = 5;
/** How long a press on a button during an action waits for its release. */
const RELEASE_WAIT_MS = 300;
const BOUNDARY = /^(pointer|mouse)(over|out|enter|leave)$/;

/**
 * Follows the Person's mouse over the Dock, so that the worker keeps Chrome's input gate open for it while an action
 * runs. Only trusted input that is not the Agent's counts, and only its place: a page can capture the mouse, and then
 * its own element is the target of a press on the Dock.
 */
export function createDockPointer(options: {
  overDock: (x: number, y: number) => boolean;
  buttonAt: (x: number, y: number) => Element | null;
  /** The Person let go of a button that they had pressed, or their release got lost. Comes after the click, if there is one. */
  released: (button: Element) => void;
  report: (pointer: DockPointer) => void;
}) {
  let last: Point | undefined;
  /** When the Person's mouse was seen last (ms since 1970). */
  let lastAt = 0;
  /** Where the Agent's pointer goes and where it was before that, the newest first. */
  let agent: Point[] = [];
  let over = false;
  let pressed: Element | null = null;
  /** The press began during an action. */
  let pressedActing = false;
  let presses = 0;
  /** The last press has had its effect without a release. */
  let spent = false;
  let reported: DockPointer = { over: false, pressed: false };

  function report() {
    const now = { over, pressed: pressed !== null };
    if (now.over === reported.over && now.pressed === reported.pressed) return;
    reported = now;
    options.report(now);
  }

  /**
   * Whether the event is at a place of the Agent's pointer and can be its. A busy page handles a move when the Agent is
   * some steps further. Chrome also sends an event for what comes or goes under the pointer where it was last, long
   * after the Agent's action. Other events are the Person's then.
   */
  function atAgentPoint(event: Event, acting: boolean) {
    if (!(event instanceof MouseEvent)) return false;
    return (acting || BOUNDARY.test(event.type)) && agent.some((point) => (
      Math.abs(event.clientX - point.x) <= TOLERANCE && Math.abs(event.clientY - point.y) <= TOLERANCE));
  }

  const onPressed = () => pressed !== null && last !== undefined && options.buttonAt(last.x, last.y) === pressed;

  /**
   * Takes a press for the whole click. While the Agent holds its button in a frame of the same process, Chrome sends that
   * frame the Person's release, so the Dock never sees it.
   */
  function useWithoutRelease() {
    const button = pressed;
    pressed = null;
    spent = true;
    if (button) options.released(button);
    report();
  }

  /** Looks again after the Dock moved or changed under a mouse that did not. */
  function refresh() {
    over = last !== undefined && options.overDock(last.x, last.y);
    report();
  }

  return {
    refresh,
    atAgentPoint,
    /** Whether a click of the mouse belongs to a press that has had its effect already. */
    get spent() { return spent; },
    /** The Agent's pointer is going there. */
    setAgentPoint(point: AgentPoint) {
      agent = [point, ...agent.slice(0, AGENT_POINTS - 1)];
    },
    /** The Person's mouse was in a frame of the page at that time. */
    leave(at: number) {
      if (at < lastAt) return;
      last = undefined;
      refresh();
    },
    /** The document no longer has a Dock or a worker to tell. */
    reset() {
      agent = [];
      over = false;
      pressed = null;
      reported = { over: false, pressed: false };
    },
    /** Takes a trusted mouse event that is not the Agent's. */
    track(event: MouseEvent, acting: boolean) {
      // The pointer is where the Person has it now.
      if (event.type === 'pointermove' && !acting) agent = [];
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
        case 'pointerdown': {
          const stayed = onPressed();
          last = { x, y };
          if (event.type === 'pointermove' && !(event.buttons & 1) && pressed) {
            // The release came in between.
            if (pressedActing && stayed && onPressed()) useWithoutRelease();
            else pressed = null;
          }
          refresh();
          break;
        }
        case 'pointerout':
          // It may go to a frame, whose moves do not come here. Without a target it left the window.
          last = event.relatedTarget ? { x, y } : undefined;
          refresh();
          break;
        case 'mousedown': {
          if (event.button !== 0) break;
          pressed = options.overDock(x, y) ? options.buttonAt(x, y) : null;
          pressedActing = acting;
          spent = false;
          const press = ++presses;
          if (pressed && acting) setTimeout(() => { if (press === presses && onPressed()) useWithoutRelease(); }, RELEASE_WAIT_MS);
          report();
          break;
        }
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
