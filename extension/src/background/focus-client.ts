import type { ExtensionToBroker } from '../../../shared/protocol.ts';

const LEASE_MS = 1_000;
const WAIT_MS = 1_500;
const MAX_REFUSALS = 2;

type Send = (message: ExtensionToBroker) => void;

// The extension's side of the focus guard: asks the Broker for a quiet lease before a Space window
// opens in the background, and keeps the window active before each press on X11.
export function createFocusClient() {
  let send: Send | undefined;
  let guard = false;
  let display: 'x11' | 'wayland' | 'other' = 'other';
  // Counted apart: a compositor that refuses the focus says nothing about the leases.
  let refusedLeases = 0;
  let refusedActivations = 0;
  let nextId = 0;
  const waiting = new Map<number, (ok: boolean) => void>();

  return {
    configure(features: { focusGuard: boolean; display?: 'x11' | 'wayland' | 'other' }, link: Send) {
      guard = features.focusGuard;
      display = features.display ?? 'other';
      send = link;
      refusedLeases = 0;
      refusedActivations = 0;
    },
    quietDone(id: number, ok: boolean) {
      waiting.get(id)?.(ok);
    },
    reset() {
      send = undefined;
      for (const resolve of waiting.values()) resolve(false);
    },
    /** Resolves when the window may open; a refused or slow lease only means focus may be taken. */
    async quietBeforeWindow() {
      if (!guard || !send || refusedLeases >= MAX_REFUSALS) return;
      const id = ++nextId;
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), WAIT_MS + 500);
        waiting.set(id, (value) => { clearTimeout(timer); resolve(value); });
        send!({ t: 'quiet', id, ms: LEASE_MS, expires: Date.now() + WAIT_MS });
      });
      waiting.delete(id);
      if (ok) refusedLeases = 0;
      // Windows that open together wait for one another. That is no reason to stop asking.
      else if (!waiting.size) refusedLeases += 1;
    },
    async activateBeforePress(windowId: number) {
      if (display === 'other' || (display === 'wayland' && refusedActivations >= MAX_REFUSALS)) return;
      const active = await chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
      if (display === 'wayland' && !active?.focused) refusedActivations += 1;
    },
  };
}

export const focusClient = createFocusClient();
