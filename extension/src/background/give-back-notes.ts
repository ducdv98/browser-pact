import type { GiveBackNote } from '../../../shared/protocol.ts';

const storageKey = 'giveBackNotes';
type SpaceNotes = { draft: string; unread: GiveBackNote[] };

/** The service worker owns the draft and delivery state for each Space. */
export class GiveBackNotes {
  private spaces: Record<number, SpaceNotes> = {};
  private saved = Promise.resolve();

  async restore() {
    // Session storage is trusted-context only and lasts for this browser run.
    const stored = await chrome.storage.session.get<{ [storageKey]?: Record<number, SpaceNotes> }>(storageKey);
    this.spaces = stored[storageKey] ?? {};
  }

  draft(spaceId: number) {
    return this.spaces[spaceId]?.draft ?? '';
  }

  edit(spaceId: number, draft: string) {
    const state = this.spaces[spaceId];
    if (draft !== (state?.draft ?? '')) this.save(spaceId, { draft, unread: state?.unread ?? [] });
  }

  sendDraft(spaceId: number) {
    const state = this.spaces[spaceId];
    if (!state?.draft) return;
    const { draft, unread } = state;
    const notes = draft.trim() ? [...unread, { id: crypto.randomUUID(), text: draft }] : unread;
    this.save(spaceId, { draft: '', unread: notes });
  }

  async peek(spaceId: number) {
    await this.saved.catch(() => undefined);
    return this.spaces[spaceId]?.unread[0] ?? null;
  }

  markRead(spaceId: number, id: string) {
    const state = this.spaces[spaceId];
    if (state?.unread[0]?.id === id) {
      return this.save(spaceId, { ...state, unread: state.unread.slice(1) });
    }
    return this.saved;
  }

  private save(spaceId: number, state: SpaceNotes) {
    const spaces = { ...this.spaces };
    if (state.draft || state.unread.length) spaces[spaceId] = state;
    else delete spaces[spaceId];
    this.spaces = spaces;
    this.saved = this.saved.catch(() => undefined).then(() => chrome.storage.session.set({ [storageKey]: spaces }));
    void this.saved.catch(() => console.warn('Could not save Give-back notes for this browser run.'));
    return this.saved;
  }
}
