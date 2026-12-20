import { isOverviewSender } from '../overview/messages.ts';
import type { HandoffNoticeRequest } from '../overview/messages.ts';
import type { SpaceRegistry } from './spaces.ts';

const preferenceKey = 'handoffNoticesEnabled';
const permission: chrome.permissions.Permissions = { permissions: ['notifications'] };
const noticePrefix = 'handoff:';

export function registerHandoffNotice(registry: SpaceRegistry, recovered: Promise<unknown>) {
  let clickEvent: typeof chrome.notifications.onClicked | undefined;

  async function focusSpace(id: string) {
    const match = /^handoff:(\d+):[\da-f-]+$/.exec(id);
    if (!match) return;
    await recovered;
    const space = registry.liveSpace(Number(match[1]));
    if (!space || space.closed) return;
    const window = await chrome.windows.get(space.windowId);
    await chrome.windows.update(space.windowId, window.state === 'minimized'
      ? { state: 'normal', focused: true } : { focused: true });
    await chrome.notifications?.clear(id);
  }

  function notifications() {
    const api = chrome.notifications;
    if (api && api.onClicked !== clickEvent) {
      api.onClicked.addListener((id) => { void focusSpace(id).catch(() => undefined); });
      clickEvent = api.onClicked;
    }
    return api;
  }

  // Register during worker startup when the optional permission is already granted.
  notifications();

  async function isEnabled() {
    const saved = await chrome.storage.local.get(preferenceKey);
    return saved[preferenceKey] === true && await chrome.permissions.contains(permission);
  }

  async function preference(request: HandoffNoticeRequest) {
    await recovered;
    if (request.action === 'get') return isEnabled();
    const enabled = request.enabled && await chrome.permissions.contains(permission);
    if (enabled) notifications();
    await chrome.storage.local.set({ [preferenceKey]: enabled });
    return enabled;
  }

  chrome.runtime.onMessage.addListener((request: HandoffNoticeRequest, sender, reply) => {
    if (request?.type !== 'handoff-notice' || !isOverviewSender(sender) ||
        (request.action !== 'get' && (request.action !== 'set' || typeof request.enabled !== 'boolean'))) return;
    void preference(request).then((enabled) => reply({ ok: true, enabled }), () => reply({ ok: false }));
    return true;
  });

  return async (spaceId: number, reason: string) => {
    const id = `${noticePrefix}${spaceId}:${crypto.randomUUID()}`;
    try {
      await recovered;
      if (!await isEnabled()) return;
      await notifications()?.create(id, {
        type: 'basic',
        iconUrl: 'icon-128.png',
        title: 'Hand-off',
        message: reason,
      });
    } catch {
      // The notification is optional and the hand-off has already succeeded.
    }
  };
}
