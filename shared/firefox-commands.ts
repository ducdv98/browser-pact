import { isLocalUrl } from './local-url.ts';
import type { Emulation, InterceptRule } from './page-settings.ts';
import type { ProtocolError } from './protocol.ts';
import type { MatchInfo, TargetSpec } from './target.ts';

export type FirefoxStep =
  | { kind: 'context'; frameIds: number[] }
  | { kind: 'navigate'; context: string; url: string; wait: 'none' | 'complete' }
  | { kind: 'reload'; context: string; wait: 'none' | 'complete' }
  | { kind: 'page'; context: string; selector?: string }
  | { kind: 'snapshot'; context: string; root?: TargetSpec }
  | { kind: 'frames'; context: string }
  /** What is at a point of the view. The Person asks, not an Agent. */
  | { kind: 'pick'; context: string; point: { x: number; y: number } }
  | { kind: 'dialog'; context: string; accept: boolean; promptText?: string }
  /** `element`: a handle that a page script returned, or the element's ID in Firefox. */
  | { kind: 'upload'; context: string; frame?: string; element: FirefoxElement; files: string[] }
  /** The whole of the emulation and interception that the tab should have. */
  | { kind: 'settings'; context: string; emulation: Emulation | null; rules: InterceptRule[] }
  | { kind: 'body'; context: string; request: string; data: 'request' | 'response' }
  | { kind: 'script'; context: string; frame?: string; script: PageScript }
  /** `frame`: a frame of another origin, which takes no input sent to the tab. The points are then its own. */
  | { kind: 'input'; context: string; frame?: string; input: FirefoxInput; documents?: { frameId: string; loaderId: string }[] };

/** One function that runs in browser-pact's sandbox of a frame. A handle names an object that an earlier one returned. */
export interface PageScript {
  function: string;
  this?: string;
  args?: ({ value: unknown } | { handle: string })[];
  /** The result stays in the page and its handle comes back. */
  byHandle?: boolean;
  deadlineMs?: number;
  /** Handles to let go. */
  disown?: string[];
  /**
   * `page`: among the page's own scripts instead of in the sandbox, for what has to change what those do.
   * `agent`: the source is the Agent's, and runs in a sandbox of its own, where what it leaves running can be stopped.
   */
  realm?: 'page' | 'agent';
}

/** The BiDi sandbox of the scripts that an Agent writes. */
export const AGENT_SANDBOX = 'browser-pact-script';

export type FirefoxElement = { handle: string; realm?: 'page' } | { sharedId: string };

/** One input step: the Broker carries it out in one `input.performActions`. */
export type FirefoxInput =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button: 0 | 1 | 2; count: number }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number }
  /** A button that goes down and stays down, and one that comes up again. */
  | { type: 'press' | 'release'; x: number; y: number; button: 0 | 1 | 2 }
  /** Lets go of every button and key that is still held. */
  | { type: 'release-all' }
  | { type: 'key'; events: { down: boolean; key: string }[] };

/** The element at a point, in the frame `frameId` of the document `token`, with the ID that a Snapshot gives it. */
export interface FirefoxPick { frameId: string; token: string; id: number; kind: string; label: string; address: string }

/** The steps that the extension may ask for on the Person's behalf, without a request of an Agent. */
export const FIREFOX_PERSON_STEPS: readonly FirefoxStep['kind'][] = ['context', 'pick'];

/** The steps the Broker may forward for each operation. */
export const FIREFOX_STEPS: Partial<Record<string, readonly FirefoxStep['kind'][]>> = {
  'tabs.navigate': ['context', 'navigate', 'reload', 'page'],
  'tabs.snapshot': ['context', 'snapshot'],
  'tabs.frames': ['context', 'frames'],
  'page.script': ['context', 'script'],
  'input.batch': ['context', 'input'],
  'page.watch': ['context'],
  'page.settings': ['context', 'navigate', 'settings'],
  'page.body': ['context', 'body'],
  'page.upload': ['context', 'upload'],
  'page.dialog': ['context', 'dialog'],
};

/** A node as the walker writes it. */
export type WalkedNode = [
  id: number, role: string, name: string, value: string | null, properties: [string, unknown][],
  attributes: Record<string, string> | null, inViewport: boolean, childIds: number[],
];
export interface WalkedDocument {
  token: string;
  url: string;
  title: string;
  nodes: WalkedNode[];
  /** Iframes, in the order of the windows that come with the reply. */
  owners: { id: number; name: string; elementId: string }[];
}

/** A frame as the Broker reads it. `owner` is the iframe that holds it, if that was found in its parent. */
export interface FirefoxFrame {
  frameId: string;
  parentFrameId?: string;
  owner?: { id: number; name: string; elementId: string; token: string };
  document: WalkedDocument;
  /** How many of its iframes have content that could not be read. */
  unread?: number;
  /** The answer of `matchRoot`, when a selector was asked for. */
  match?: { total: number; visibleCount: number; info: MatchInfo[]; id?: number } | { invalid: string };
}

export type FirefoxApproval = { t: 'firefox.step'; requestId: number; id: number; step: FirefoxStep };
export type FirefoxReply = { t: 'firefox.done'; requestId: number; id: number } & (
  { ok: true; result: unknown } | { ok: false; error: ProtocolError }
);

export function firefoxNavigationUrl(url: string) {
  return !isLocalUrl(url) && (/^(?:https?:|data:|blob:)/i.test(url) || /^about:blank(?:#.*)?$/i.test(url));
}
