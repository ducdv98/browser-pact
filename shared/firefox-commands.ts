import { isLocalUrl } from './local-url.ts';
import type { ProtocolError } from './protocol.ts';
import type { MatchInfo, TargetSpec } from './target.ts';

export type FirefoxStep =
  | { kind: 'context'; frameIds: number[] }
  | { kind: 'navigate'; context: string; url: string; wait: 'none' | 'complete' }
  | { kind: 'reload'; context: string; wait: 'none' | 'complete' }
  | { kind: 'page'; context: string; selector?: string }
  | { kind: 'snapshot'; context: string; root?: TargetSpec }
  | { kind: 'frames'; context: string };

/** The steps the Broker may forward for each operation. */
export const FIREFOX_STEPS: Partial<Record<string, readonly FirefoxStep['kind'][]>> = {
  'tabs.navigate': ['context', 'navigate', 'reload', 'page'],
  'tabs.snapshot': ['context', 'snapshot'],
  'tabs.frames': ['context', 'frames'],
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
