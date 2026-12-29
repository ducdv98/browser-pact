import { MAX_GIVE_BACK_POINTERS } from '../../../shared/protocol.ts';
import type { PickInput, PickMode } from '../overlay-messages.ts';
import type { ElementPointer } from '../../../shared/protocol.ts';
import type { GiveBackNotes } from './give-back-notes.ts';
import type { OverlayChannel } from './overlay-channel.ts';
import type { SpaceTab } from './spaces.ts';

/** Finds what is at a point of a tab's view: with the debugger, or in Firefox through the Broker. */
export interface PointerInspector {
  pickElement(tab: SpaceTab, point: { x: number; y: number }, signal: AbortSignal): Promise<ElementPointer | undefined>;
}

const cannotPick = 'This page or frame cannot be pointed at.';
type Pick = {
  tab: SpaceTab;
  token: string;
  panel: chrome.runtime.Port;
  top: chrome.runtime.Port;
  lifetime: AbortController;
  armed: boolean;
  inspecting: boolean;
};

export class ElementPicker {
  private readonly pending = new Map<number, Pick>();
  private readonly feedback = new WeakMap<SpaceTab, string>();
  private readonly channel: OverlayChannel;
  private readonly inspector: PointerInspector;
  private readonly notes: GiveBackNotes;
  private readonly changed: () => void;

  constructor(channel: OverlayChannel, inspector: PointerInspector, notes: GiveBackNotes, changed: () => void) {
    this.channel = channel;
    this.inspector = inspector;
    this.notes = notes;
    this.changed = changed;
    chrome.tabs.onActivated.addListener(({ windowId, tabId }) => {
      const pick = this.pending.get(windowId);
      if (pick && pick.tab.tabId !== tabId) this.finish(pick);
    });
  }

  view(tab: SpaceTab) {
    const pick = this.pending.get(tab.space.windowId);
    return { picking: pick?.tab === tab && pick.armed, pickFeedback: this.feedback.get(tab) };
  }

  toggle(tab: SpaceTab, panel: chrome.runtime.Port) {
    const current = this.pending.get(tab.space.windowId);
    if (current) {
      this.finish(current);
      if (current.tab === tab) return;
    }
    if (this.notes.pointers(tab.space.summary.spaceId).length >= MAX_GIVE_BACK_POINTERS) return;
    const top = this.channel.frame(tab.tabId, 0).document;
    if (!top || !tab.managed || tab.local || tab.blockedLocal) {
      this.feedback.set(tab, cannotPick);
      this.changed();
      return;
    }

    const pick: Pick = { tab, token: crypto.randomUUID(), panel, top, lifetime: new AbortController(), armed: false, inspecting: false };
    const { signal } = pick.lifetime;
    this.pending.set(tab.space.windowId, pick);
    this.feedback.delete(tab);
    const cancel = () => this.finish(pick);
    tab.lifetime.signal.addEventListener('abort', cancel, { once: true, signal });
    tab.space.controlChanges.addEventListener('change', cancel, { once: true, signal });
    for (const frameId of this.channel.frameIds(tab.tabId)) {
      if (frameId !== 0) this.updateFrame(pick, frameId);
    }
    void this.channel.request<boolean>(tab.tabId, 0, this.mode(pick), 1_000, signal, top).then((armed) => {
      if (signal.aborted) return;
      if (!armed) return this.finish(pick, cannotPick);
      pick.armed = true;
      this.changed();
    }, () => this.finish(pick, cannotPick));
  }

  cancel(tab: SpaceTab) {
    const pick = this.pending.get(tab.space.windowId);
    if (pick?.tab === tab) this.finish(pick);
  }

  disconnectPanel(panel: chrome.runtime.Port) {
    for (const pick of this.pending.values()) {
      if (pick.panel === panel) this.finish(pick);
    }
  }

  connectFrame(tabId: number, frameId: number, port: chrome.runtime.Port) {
    const pick = [...this.pending.values()].find(({ tab }) => tab.tabId === tabId);
    if (pick && frameId !== 0) this.updateFrame(pick, frameId);
    if (frameId === 0) port.onDisconnect.addListener(() => {
      const active = [...this.pending.values()].find(({ top }) => top === port);
      if (active) this.finish(active);
    });
  }

  input(tab: SpaceTab, frameId: number, port: chrome.runtime.Port, input: PickInput) {
    const pick = this.pending.get(tab.space.windowId);
    if (!pick || pick.tab !== tab || pick.token !== input.token ||
        this.channel.frame(tab.tabId, frameId).document !== port) return;
    if (!input.point) {
      this.finish(pick, input.unavailable ? cannotPick : undefined);
      return;
    }
    if (frameId !== 0 || pick.top !== port || pick.inspecting) return;
    pick.inspecting = true;
    const signal = AbortSignal.any([pick.lifetime.signal, AbortSignal.timeout(3_000)]);
    void this.inspector.pickElement(tab, input.point, signal).then((pointer) => {
      if (signal.aborted) return this.finish(pick, cannotPick);
      if (pointer) this.notes.addPointer(tab.space, pointer);
      this.finish(pick, pointer ? undefined : cannotPick);
    }, () => this.finish(pick, cannotPick));
  }

  private mode(pick: Pick): PickMode {
    return { type: 'element-pick-mode', token: pick.token };
  }

  private updateFrame(pick: Pick, frameId: number) {
    this.channel.post(pick.tab.tabId, frameId, this.mode(pick));
  }

  private finish(pick: Pick, feedback?: string) {
    if (pick.lifetime.signal.aborted) return;
    this.pending.delete(pick.tab.space.windowId);
    pick.lifetime.abort();
    if (feedback) this.feedback.set(pick.tab, feedback);
    for (const frameId of this.channel.frameIds(pick.tab.tabId)) {
      this.channel.post(pick.tab.tabId, frameId, { type: 'element-pick-mode', token: null });
    }
    this.changed();
  }
}
