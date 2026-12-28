import { openPanel, spaceFeaturesUnavailable } from '#extension-platform';
import { protocolError } from '../../../shared/protocol-error.ts';
import { cardModel } from '../overview/cards.ts';
import { isOverviewSender } from '../overview/messages.ts';
import type { OverviewAction, OverviewActionResult } from '../overview/messages.ts';
import { checkedFailure, failure, integer } from './failure.ts';
import { focusClient } from './focus-client.ts';
import type { Space, SpaceRegistry } from './spaces.ts';

const controlEvents = {
  takeover: 'HUMAN_TAKEOVER',
  giveBack: 'HUMAN_GIVE_BACK',
  pause: 'HUMAN_PAUSE',
  resume: 'HUMAN_RESUME',
  stop: 'HUMAN_STOP',
} as const;

const actions = new Set<OverviewAction['action']>([
  'create', 'open', 'takeover', 'giveBack', 'pause', 'resume', 'stop', 'close', 'rename', 'dismiss', 'panel',
]);

export function registerOverviewActions(registry: SpaceRegistry, recovered: Promise<unknown>) {
  function liveSpace(id: number) {
    integer(id, 'spaceId');
    const space = registry.liveSpace(id);
    if (!space || space.closed) throw failure('SPACE_NOT_FOUND', 'This Space is no longer open.');
    return space;
  }

  async function focus(space: Space) {
    focusClient.letFocusMove();
    const window = await chrome.windows.get(space.windowId);
    await chrome.windows.update(space.windowId, window.state === 'minimized'
      ? { state: 'normal', focused: true } : { focused: true });
  }

  async function act(request: OverviewAction) {
    // Chrome requires the call to open the side panel to run inside the message's user gesture.
    if (request.action === 'panel') {
      const space = liveSpace(request.spaceId);
      const tab = [...space.tabs.values()].find(({ info }) => info.active);
      if (!tab) throw failure('TAB_NOT_IN_SPACE', 'There is no active tab in this Space.');
      await openPanel(tab.tabId);
      return focus(space);
    }
    await recovered;
    if (request.action === 'create') {
      await registry.createForPerson();
      return;
    }
    const space = liveSpace(request.spaceId);
    switch (request.action) {
      case 'open': return focus(space);
      case 'close': return registry.closeForPerson(space);
      case 'rename':
        registry.rename(space, request.name);
        return;
      case 'dismiss':
        if (space.summary.error != null) {
          space.summary.error = null;
          registry.changed(space);
        }
        return;
      default: {
        const { primary, secondary } = cardModel(space.summary);
        if (request.action !== 'stop' && request.action !== primary && request.action !== secondary) {
          throw failure('BAD_REQUEST', 'The Space changed. Choose an available action on its card.');
        }
        registry.personControl(space, { type: controlEvents[request.action] });
      }
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, reply: (result: OverviewActionResult) => void) => {
    if (request?.type !== 'overview-action' || !actions.has(request.action) || !isOverviewSender(sender)) return;
    if (spaceFeaturesUnavailable) {
      reply({ ok: false, code: 'UNSUPPORTED', error: spaceFeaturesUnavailable });
      return;
    }
    void act(request).then(() => reply({ ok: true }), (error) => {
      reply({ ok: false, error: protocolError(checkedFailure(error)).message });
    });
    return true;
  });
}
