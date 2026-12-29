import { shieldActive } from '../../../shared/control.ts';
import type { ExtensionToBroker } from '../../../shared/protocol.ts';
import type { SpaceRegistry, SpaceTab } from './spaces.ts';

/** Which tabs' requests and console messages the Broker collects, for as long as their Agent drives them. */
export class FirefoxObservation {
  private readonly watched = new Map<number, { context: string; agentKey: string }>();
  private readonly registry: SpaceRegistry;
  private readonly post: (message: ExtensionToBroker) => void;

  constructor(registry: SpaceRegistry, post: (message: ExtensionToBroker) => void) {
    this.registry = registry;
    this.post = post;
  }

  watch(tab: SpaceTab, context: string) {
    const agentKey = this.driver(tab);
    const current = this.watched.get(tab.tabId);
    if (!agentKey || current?.agentKey === agentKey && current.context === context) return;
    this.watched.set(tab.tabId, { context, agentKey });
    this.post({ t: 'firefox.watch', context, tabId: tab.tabId, agentKey });
  }

  /** Lifts what an Agent has on a tab that it does not drive any more. */
  sync() {
    for (const [tabId, { context, agentKey }] of this.watched) {
      const tab = this.registry.byTab(tabId);
      if (tab && this.driver(tab) === agentKey) continue;
      this.watched.delete(tabId);
      this.post({ t: 'firefox.lift', context });
    }
  }

  /** The Broker that knew of them is gone. */
  reset() { this.watched.clear(); }

  private driver(tab: SpaceTab) {
    if (tab.space.closed || !shieldActive(tab.space.summary)) return undefined;
    return this.registry.owner(tab.space)?.agentKey;
  }
}
