import { isLocalUrl } from './local-url.ts';
import type { ProtocolError } from './protocol.ts';

export type FirefoxStep =
  | { kind: 'context'; frameIds: number[] }
  | { kind: 'navigate'; context: string; url: string; wait: 'none' | 'complete' }
  | { kind: 'reload'; context: string; wait: 'none' | 'complete' }
  | { kind: 'page'; context: string; selector?: string };

export type FirefoxApproval = { t: 'firefox.step'; requestId: number; id: number; step: FirefoxStep };
export type FirefoxReply = { t: 'firefox.done'; requestId: number; id: number } & (
  { ok: true; result: unknown } | { ok: false; error: ProtocolError }
);

export function firefoxNavigationUrl(url: string) {
  return !isLocalUrl(url) && (/^(?:https?:|data:|blob:)/i.test(url) || /^about:blank(?:#.*)?$/i.test(url));
}
