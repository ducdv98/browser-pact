import { failure } from './failure.ts';
import { shieldActive } from '../../../shared/control.ts';
import type { ExtensionToBroker } from '../../../shared/protocol.ts';
import type { SpaceRegistry, SpaceTab } from './spaces.ts';

export const dialogInTheWay = () =>
  failure('ELEMENT_NOT_ACTIONABLE', 'A JavaScript dialog is open on this tab. Answer it with browser_dialog, then retry.');

/** Which tabs show a JavaScript dialog, which freezes their page. */
export class FirefoxDialogs {
  private readonly open = new Set<number>();
  private readonly waiting = new Map<number, Set<() => void>>();

  has(tabId: number) { return this.open.has(tabId); }

  set(tabId: number, open: boolean) {
    if (!open) {
      this.open.delete(tabId);
      return;
    }
    this.open.add(tabId);
    for (const tell of this.waiting.get(tabId) ?? []) tell();
    this.waiting.delete(tabId);
  }

  clear() { this.open.clear(); }

  /** Resolves when a dialog opens on the tab, until `signal` is aborted. */
  opened(tabId: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const waiting = this.waiting.get(tabId) ?? new Set();
      this.waiting.set(tabId, waiting.add(resolve));
      signal.addEventListener('abort', () => waiting.delete(resolve), { once: true });
    });
  }
}

/** Which tabs' requests and console messages the Broker collects, for as long as their Agent drives them. */
export class FirefoxObservation {
  readonly dialogs = new FirefoxDialogs();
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
      // The Broker says again what is open when an Agent drives the tab again.
      this.dialogs.set(tabId, false);
      this.post({ t: 'firefox.lift', context });
    }
  }

  /** The Broker that knew of them is gone. */
  reset() {
    this.watched.clear();
    this.dialogs.clear();
  }

  private driver(tab: SpaceTab) {
    if (tab.space.closed || !shieldActive(tab.space.summary)) return undefined;
    return this.registry.owner(tab.space)?.agentKey;
  }
}
