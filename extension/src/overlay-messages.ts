import type { OperationArgs } from '../../shared/protocol.ts';
import type { DockAction, DockPosition, DockState } from './dock.ts';

export const OVERLAY_PORT = 'overlay';
export const HEARTBEAT_MS = 2_000;
export const CLAIM_KEY = 'browser-pact-claim';

export interface Permit {
  kind: 'mouse' | 'wheel' | 'key' | 'text' | 'touch' | 'drag';
  x?: number;
  y?: number;
  key?: string;
  /** Which of Alt, Control, Meta and Shift the key comes with, as in `Input.dispatchKeyEvent`. */
  modifiers?: number;
  /** Lifetime in milliseconds from the moment the permit is installed. */
  lifetimeMs: number;
  /** What the step does to a button or a key. The permit admits only the events that follow from it. Without it, a whole click. */
  press?: 'down' | 'up' | 'move' | 'click';
  /** With `press: 'click'`, a step that makes whole clicks: how many. */
  count?: number;
  /** The key events of a step that presses and releases keys, such as a chord. Each is admitted once. */
  keys?: { type: 'keydown' | 'keyup'; key: string; modifiers: number }[];
  /** The `button` of the step's own button events. */
  button?: number;
  /** Where the fingers of a touch step are. */
  touches?: { x: number; y: number }[];
  /** The secret carried by agent drag events. */
  secret?: string;
}

export interface Box { width: number; height: number; quad: { x: number; y: number }[] }

export type HitResult =
  /** `draggable`: the page has marked it, or an element around it, for HTML5 drag-and-drop. */
  | { kind: 'page'; tag: string; interactive: boolean; draggable?: boolean }
  | { kind: 'frame'; nonce: string; box: Box; sameOrigin: boolean }
  | { kind: 'none' };

export interface PermitReport {
  /** Trusted input events of any origin seen since the permit was installed. */
  saw: number;
  /** Trusted input events of any origin seen since the gate was armed, without those that a resting pointer makes. */
  seenSinceArm: number;
  /** The document got the press of this step. */
  pressed: boolean;
  /** How many presses of the step it got, and how many clicks of them. */
  presses: number;
  clicks: number;
  /** The page got the step's own input only after the permit ended, so the overlay kept it from the page. */
  refusedLate: boolean;
  clicked: boolean;
  pressTarget?: string;
  releaseTarget?: string;
  humanButtons: number;
  /** The Agent pressed something that Chrome's own drag can start from, and none has started. */
  canDrag: boolean;
  /** A native drag of the Agent started here and the page has not cancelled it. */
  dragStarted?: boolean;
  /** Chrome itself follows the mouse for what the Agent pressed last. A move of the Person's mouse ends that. */
  followed: boolean;
  /** The page has not got the Agent's drop, although it accepted one or a Person's mouse took the drag elsewhere. */
  dropMissing: boolean;
  /** The document may not report blocked input (injected late). */
  lateOverlay: boolean;
  /** Whether the step is a kind whose delivery the destination can judge. */
  judged: boolean;
}

export type GateRequest =
  /** `covered`: the blocker stays up, although the document admits the Agent's input. */
  | { type: 'gate-arm'; id: number; inert: boolean; paint?: boolean; covered?: boolean }
  /** Puts the blocker of an armed document up or down. The reply tells whether the page has painted since, if asked. */
  | { type: 'gate-cover'; id: number; covered: boolean; paint: boolean }
  | { type: 'gate-hit'; id: number; x: number; y: number }
  | { type: 'gate-focus'; id: number }
  | { type: 'gate-permit'; id: number; permit: Permit }
  | { type: 'gate-revoke'; id: number }
  /** The permit takes no input that Chrome gets from now on, but still what the page has yet to handle. No reply. */
  | { type: 'gate-lapse'; id: number }
  | { type: 'gate-mark'; id: number }
  | { type: 'gate-check'; id: number }
  | { type: 'gate-seen'; id: number }
  /** Replies after that time. */
  | { type: 'gate-wait'; id: number; ms: number }
  | { type: 'gate-reset'; id: number };

export type CursorUpdate = { type: 'cursor'; x: number; y: number; eventType: string };
export type ActivityUpdate = CursorUpdate | { type: 'action-label'; label?: string };
export type RecordingMode = OperationArgs['record.state']['mode'];
export type RecordingUpdate = { type: 'record-mode'; mode: RecordingMode };

export type OverlayQuery = GateRequest | { type: 'capture-visibility'; id: number; hidden: boolean }
  | (RecordingUpdate & { id: number })
  | (PickMode & { id: number });

export type PickMode = { type: 'element-pick-mode'; token: string | null };
export type PickInput = { type: 'element-pick-input'; token: string; point?: { x: number; y: number }; unavailable?: boolean };

/** The Person pressed Tab in a frame while the Agent drives; only the top frame has the Dock. */
export type DockFocus = { type: 'dock-focus'; backward: boolean };

/** The Person's mouse was in a frame at that time, so not on the Dock. Chrome does not always tell the top document that it left. */
export type MouseInFrame = { type: 'mouse-in-frame'; at: number };
/** The Person's mouse moved over this document at that time (ms since 1970). Sent at most every 50 ms, unless the document is armed. */
export type MouseMoved = { type: 'mouse-moved'; at: number };
/** The Person pressed a mouse button beside the Dock while the Agent has control. Sent at most every 50 ms. `acting`: during an action. */
export type HumanPress = { type: 'human-press'; acting: boolean };

/** Where the Agent's own pointer goes next, in the top document. It is not the Person's, whichever document gets it. */
export type AgentPoint = { type: 'agent-point'; x: number; y: number };

/** Where the Person's mouse is, as far as the Dock is concerned. */
export interface DockPointer {
  over: boolean;
  /** They hold the main button, which went down on one of the Dock's buttons. */
  pressed: boolean;
}

export type GateReply = { type: 'gate-reply'; id: number; result?: unknown };

export type OverlayRequest =
  | { type: 'heartbeat' }
  | { type: 'shortcut'; command: string }
  | { type: 'foreign-frame-removed' }
  | { type: 'action'; action: DockAction }
  | { type: 'position-get' }
  | DockFocus
  | MouseMoved
  | HumanPress
  | { type: 'position'; position: DockPosition }
  | { type: 'claimed'; nonce: string }
  /** A Person pressed or released a button while the Agent held one. */
  | { type: 'human-button' }
  | ({ type: 'dock-pointer' } & DockPointer)
  /** A Person used a key while the Agent drives. */
  | { type: 'human-key' }
  | PickInput
  | GateReply;

/** The command shortcuts, for a browser that does not act on a shortcut whose key the Shield cancelled. */
export type ShortcutList = {
  type: 'shortcuts';
  /** `gesture`: only the browser itself can carry it out, from the key. */
  shortcuts: { command: string; shortcut: string; gesture?: boolean }[];
};

export type OverlayUpdate =
  | ShortcutList
  | { type: 'state'; state: DockState | null }
  | { type: 'position'; position: DockPosition }
  | DockFocus
  | MouseInFrame
  | AgentPoint
  | OverlayQuery
  | ActivityUpdate
  | PickMode
  | RecordingUpdate;
