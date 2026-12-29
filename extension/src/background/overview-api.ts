import { isOwnExtensionSender, recoveryUnavailable } from '#extension-platform';
import { protocolError } from '../../../shared/protocol-error.ts';
import type { Checkpoint } from './checkpoint.ts';
import { checkedFailure } from './failure.ts';
import type { SpaceRegistry } from './spaces.ts';

export function registerOverviewApi(registry: SpaceRegistry, checkpoint: Checkpoint, recovered: Promise<unknown>) {
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== 'overview-action' || !isOwnExtensionSender(sender)) return;
    const { action, spaceId, agentKey } = message;
    if (action !== 'list-saved' && action !== 'restore' && action !== 'forget' && action !== 'assign') return;
    if (recoveryUnavailable && (action === 'restore' || action === 'forget')) {
      reply({ ok: false, code: 'UNSUPPORTED', error: recoveryUnavailable });
      return;
    }

    void recovered.then(async () => {
      switch (action) {
        case 'list-saved':
          return { ok: true, spaces: registry.listSaved(), agents: registry.connectedAgents() };
        case 'restore':
          await registry.restoreSaved(spaceId, true);
          break;
        case 'forget': {
          const saved = registry.forgetSaved(spaceId);
          try {
            await checkpoint.flush();
          } catch (error) {
            if (saved) registry.saveDormant(saved, Date.now());
            throw error;
          }
          return { ok: true };
        }
        case 'assign':
          await registry.assign(spaceId, agentKey);
          break;
      }
      await checkpoint.flush();
      return { ok: true };
    }).then(reply, (error) => {
      const { code, message } = protocolError(checkedFailure(error));
      reply({ ok: false, code, error: message });
    });
    return true;
  });
}
