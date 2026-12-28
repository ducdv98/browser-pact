import { MAX_GIVE_BACK_POINTERS } from '../../../shared/protocol.ts';
import type { ElementPointer, GiveBackNote } from '../../../shared/protocol.ts';
import type { Agent, Space } from './spaces.ts';

const storageKey = 'giveBackNotes';
const deliveryTimeoutMs = 2_000;
type SpaceNotes = { windowId: number; createdAt: number; draft: string; pointers?: ElementPointer[]; unread: GiveBackNote[] };
type Delivery = { id: string; agent: Agent; throughNoteId: string; settled: Promise<void>; release: () => void };

/** The service worker owns the draft and delivery state for each Space. */
export class GiveBackNotes {
  private spaces: Record<number, SpaceNotes> = {};
  private saved = Promise.resolve();
  private readonly deliveries = new Map<number, Delivery>();

  async restore(liveSpaces: Iterable<Space>) {
    // Session storage is trusted-context only and lasts for this browser run.
    const stored = await chrome.storage.session.get<{ [storageKey]?: Record<number, SpaceNotes> }>(storageKey);
    const notes = stored[storageKey] ?? {};
    // A Saved Space can be opened with the same ID but has no live window to reconcile.
    for (const { summary: { spaceId, createdAt }, windowId } of liveSpaces) {
      const state = notes[spaceId];
      if (state?.windowId === windowId && state.createdAt === createdAt) this.spaces[spaceId] = state;
    }
    if (Object.keys(this.spaces).length !== Object.keys(notes).length) await this.persist(this.spaces);
  }

  draft(spaceId: number) {
    return this.spaces[spaceId]?.draft ?? '';
  }

  hasUnread(spaceId: number) {
    return !!this.spaces[spaceId]?.unread.length;
  }

  edit({ summary: { spaceId, createdAt }, windowId }: Space, draft: string) {
    const state = this.spaces[spaceId];
    if (draft !== (state?.draft ?? '')) {
      this.save(spaceId, { ...state, windowId, createdAt, draft, unread: state?.unread ?? [] });
    }
  }

  pointers(spaceId: number) {
    return this.spaces[spaceId]?.pointers ?? [];
  }

  addPointer({ summary: { spaceId, createdAt }, windowId }: Space, pointer: ElementPointer) {
    const state = this.spaces[spaceId] ?? { windowId, createdAt, draft: '', unread: [] };
    const pointers = this.pointers(spaceId);
    if (pointers.length < MAX_GIVE_BACK_POINTERS) this.save(spaceId, { ...state, pointers: [...pointers, pointer] });
  }

  removePointer(spaceId: number, id: string) {
    const state = this.spaces[spaceId];
    if (state?.pointers?.some((pointer) => pointer.id === id)) {
      this.save(spaceId, { ...state, pointers: state.pointers.filter((pointer) => pointer.id !== id) });
    }
  }

  sendDraft(spaceId: number) {
    const state = this.spaces[spaceId];
    if (!state || (!state.draft && !state.pointers?.length)) return;
    const { draft, pointers, unread, ...space } = state;
    const note = draft.trim() || pointers?.length ? {
      id: crypto.randomUUID(), text: draft, sentAt: performance.timeOrigin + performance.now(),
      ...(pointers?.length ? { pointers } : {}),
    } : undefined;
    this.save(spaceId, { ...space, draft: '', unread: note ? [...unread, note] : unread });
    return note;
  }

  discard(spaceId: number) {
    this.deliveries.get(spaceId)?.release();
    if (this.spaces[spaceId]) this.save(spaceId);
  }

  async peek(spaceId: number) {
    await this.saved.catch(() => undefined);
    return this.spaces[spaceId]?.unread ?? [];
  }

  authorize(spaceId: number, throughNoteId: string, agent: Agent) {
    if (this.deliveries.has(spaceId) || !this.spaces[spaceId]?.unread.some(({ id }) => id === throughNoteId)) return null;
    // A transfer waits only for the final write. The deadline also releases a disconnected Agent's delivery.
    const id = crypto.randomUUID();
    const expiresAt = Date.now() + deliveryTimeoutMs;
    const { promise: settled, resolve } = Promise.withResolvers<void>();
    const release = () => {
      clearTimeout(timer);
      this.deliveries.delete(spaceId);
      resolve();
    };
    const timer = setTimeout(release, deliveryTimeoutMs);
    this.deliveries.set(spaceId, { id, agent, throughNoteId, settled, release });
    return { id, expiresAt };
  }

  settling(spaceId: number) {
    return this.deliveries.get(spaceId)?.settled;
  }

  finish(spaceId: number, deliveryId: string, agent: Agent, delivered: boolean) {
    const delivery = this.deliveries.get(spaceId);
    if (!delivery || delivery.id !== deliveryId || delivery.agent !== agent) return;
    delivery.release();
    return delivered ? this.markRead(spaceId, delivery.throughNoteId) : Promise.resolve();
  }

  private markRead(spaceId: number, throughNoteId: string) {
    const state = this.spaces[spaceId];
    if (state) {
      const delivered = state.unread.findIndex(({ id }) => id === throughNoteId);
      if (delivered >= 0) return this.save(spaceId, { ...state, unread: state.unread.slice(delivered + 1) });
    }
    return this.saved;
  }

  private save(spaceId: number, state?: SpaceNotes) {
    const spaces = { ...this.spaces };
    if (state && (state.draft || state.pointers?.length || state.unread.length)) spaces[spaceId] = state;
    else delete spaces[spaceId];
    this.spaces = spaces;
    return this.persist(spaces);
  }

  private persist(spaces: Record<number, SpaceNotes>) {
    this.saved = this.saved.catch(() => undefined).then(() => chrome.storage.session.set({ [storageKey]: spaces }));
    void this.saved.catch(() => console.warn('Could not save Give-back notes for this browser run.'));
    return this.saved;
  }
}
