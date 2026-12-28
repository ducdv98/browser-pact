import { debuggerApi } from '#extension-platform';
import type { OperationArgs } from '../../../shared/protocol.ts';
import type { RecordingMode } from '../overlay-messages.ts';
import { failure } from './failure.ts';
import type { Agent, SpaceRegistry } from './spaces.ts';

/** Longest wait for a drawing. A page with an open dialog cannot draw. */
const DRAW_LIMIT_MS = 1_000;

/** Makes Chrome draw a tab that it does not draw by itself, such as one behind another. Nothing uses the picture. */
async function draw(tabId: number) {
  await Promise.race([
    debuggerApi().sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'jpeg', quality: 1 }).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, DRAW_LIMIT_MS)),
  ]);
}

export function recordMode(registry: SpaceRegistry, updateOverlay: (tabId: number, mode: RecordingMode) => Promise<boolean>,
    updateBadge: (active: boolean) => void) {
  const active = new Map<number, { mode: RecordingMode; listeners: AbortController }>();
  const refreshBadge = () => updateBadge(active.size > 0);

  function clear(tabId: number) {
    const recording = active.get(tabId);
    if (!recording) return;
    active.delete(tabId);
    recording.listeners.abort();
    refreshBadge();
    return updateOverlay(tabId, null);
  }

  return {
    modeFor: (tabId: number) => active.get(tabId)?.mode ?? null,
    screencastCommand(agent: Agent, args: OperationArgs['cdp']) {
      const { tabId, method, params } = args;
      if (args.sessionId !== undefined || !active.has(tabId)
        || (method !== 'Page.screencastFrameAck' && method !== 'Page.stopScreencast')) return;
      // An existing recording can drain frames or stop while the Person controls the tab.
      // These commands use the existing root attachment and cannot send input or attach a debugger.
      const tab = registry.byTab(tabId);
      if (!tab || registry.owner(tab.space) !== agent) throw failure('NOT_OWNER', 'This agent does not own the Space.');
      tab.lifetime.signal.throwIfAborted();
      if (method === 'Page.stopScreencast') return debuggerApi().sendCommand({ tabId }, method);
      if (!Number.isSafeInteger(params.sessionId)) throw failure('BAD_REQUEST', 'Pass a screencast frame session id.');
      return debuggerApi().sendCommand({ tabId }, method, { sessionId: params.sessionId });
    },
    async set(agent: Agent, { tabId, mode }: OperationArgs['record.state'], signal?: AbortSignal) {
      if (mode !== 'live' && mode !== 'clean' && mode !== null) {
        throw failure('BAD_REQUEST', 'Pass live, clean or null as the recording mode.');
      }
      const tab = await registry.getTab(tabId, agent);
      signal?.throwIfAborted();
      tab.lifetime.signal.throwIfAborted();
      const { space } = tab;
      registry.requireOwner(space, agent);
      if (mode === null) {
        await clear(tabId);
        return { ok: true };
      }
      if (!tab.managed) {
        throw failure('TAB_NOT_MANAGED', `Tab ${tabId} was opened by the user. Use browser_tabs adopt to manage it.`);
      }
      const recording = active.get(tabId);
      if (recording) {
        recording.mode = mode;
      } else {
        const listeners = new AbortController();
        active.set(tabId, { mode, listeners });
        const { signal } = listeners;
        tab.lifetime.signal.addEventListener('abort', () => { void clear(tabId); }, { once: true, signal });
        space.controlChanges.addEventListener('change', () => {
          const owner = registry.owner(space);
          if (owner?.agentKey !== agent.agentKey || owner.reconnectProof !== agent.reconnectProof) void clear(tabId);
        }, { signal });
      }
      refreshBadge();
      if (!await updateOverlay(tabId, mode)) await draw(tabId);
      return { ok: true };
    },
  };
}
