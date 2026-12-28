import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ElementPointerTarget, GiveBackNote, GiveBackNoteBatch, GiveBackNoteDelivery, GiveBackNoteScope } from '../shared/protocol.ts';
import { limitReply } from './reply-limit.ts';

/** A single Agent serializes delivery at the reply boundary, independently of its tool execution. */
export class GiveBackNoteReplies {
  private sending = Promise.resolve();
  // Keep receipts whose acknowledgement was interrupted, for example by worker recovery.
  private readonly sent = new Set<string>();
  private readonly home: string;
  private readonly peek: (scope: GiveBackNoteScope, signal: AbortSignal) => Promise<GiveBackNoteBatch | null>;
  private readonly authorize: (spaceId: number, throughNoteId: string, signal: AbortSignal) => Promise<GiveBackNoteDelivery | null>;
  private readonly finish: (spaceId: number, deliveryId: string, delivered: boolean) => Promise<unknown>;

  private readonly pointerRef?: (target: ElementPointerTarget) => string;

  constructor(
    home: string, peek: GiveBackNoteReplies['peek'], authorize: GiveBackNoteReplies['authorize'],
    finish: GiveBackNoteReplies['finish'], pointerRef?: GiveBackNoteReplies['pointerRef'],
  ) {
    this.home = home;
    this.peek = peek;
    this.authorize = authorize;
    this.finish = finish;
    this.pointerRef = pointerRef;
  }

  send(
    scope: GiveBackNoteScope, reply: CallToolResult, limit: number | undefined,
    signal: AbortSignal, send: (reply: CallToolResult) => Promise<void>,
  ) {
    const done = this.sending.then(async () => {
      if (signal.aborted) return;
      const batch = await this.peek(scope, signal).catch(() => null);
      if (signal.aborted) return;
      const notes = batch?.notes ?? [];
      const inline = notes.filter(({ id }) => !this.sent.has(id)).map((note) => ({
        type: 'text' as const,
        text: this.noteText(note),
        _meta: { 'browser-pact/give-back-note': true },
      }));
      const limited = await limitReply(reply, this.home, limit, inline);
      if (signal.aborted) return;
      const last = notes.at(-1);
      if (!batch || !last) return send(limited);
      const sendOrdinary = async () => {
        if (signal.aborted) return;
        const ordinary = inline.length ? await limitReply(reply, this.home, limit) : limited;
        if (!signal.aborted) await send(ordinary);
      };
      const delivery = await this.authorize(batch.spaceId, last.id, signal).catch(() => null);
      if (!delivery) return sendOrdinary();
      let delivered = false;
      try {
        if (signal.aborted) return;
        if (Date.now() >= delivery.expiresAt) return await sendOrdinary();
        await send(limited);
        delivered = true;
        for (const { id } of notes) this.sent.add(id);
      } finally {
        try {
          await this.finish(batch.spaceId, delivery.id, delivered);
          if (delivered) for (const { id } of notes) this.sent.delete(id);
        } catch { /* Retry when these notes next come back from the extension. */ }
      }
    });
    this.sending = done.catch(() => undefined);
    return done;
  }

  private noteText(note: GiveBackNote) {
    const pointers = note.pointers?.map(({ target, description: { kind, label, address } }) => {
      const ref = this.pointerRef?.(target);
      return `- ${ref ? `${ref} (tab ${target.tabId}): ` : ''}${kind}${label ? ` ${JSON.stringify(label)}` : ''} at ${JSON.stringify(address)}`;
    });
    if (!pointers?.length) return `Give-back note from the Person:\n${note.text}`;
    const words = note.text.trim() ? `${note.text}\n\n` : '';
    return `Give-back note from the Person:\n${words}Element pointers:\n${pointers.join('\n')}`;
  }
}
