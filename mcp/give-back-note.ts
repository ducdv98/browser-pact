import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ElementPointerTarget, GiveBackNote, GiveBackNoteScope } from '../shared/protocol.ts';
import { limitReply } from './reply-limit.ts';

type Delivery = { spaceId: number; note: GiveBackNote };

/** A single Agent serializes delivery at the reply boundary, independently of its tool execution. */
export class GiveBackNoteReplies {
  private sending = Promise.resolve();
  // Keep receipts whose acknowledgement was interrupted, for example by worker recovery.
  private readonly sent = new Set<string>();
  private readonly home: string;
  private readonly peek: (scope: GiveBackNoteScope, signal: AbortSignal) => Promise<Delivery | null>;
  private readonly markRead: (spaceId: number, noteId: string) => Promise<unknown>;
  private readonly pointerRef?: (target: ElementPointerTarget) => string;

  constructor(
    home: string, peek: GiveBackNoteReplies['peek'], markRead: GiveBackNoteReplies['markRead'],
    pointerRef?: GiveBackNoteReplies['pointerRef'],
  ) {
    this.home = home;
    this.peek = peek;
    this.markRead = markRead;
    this.pointerRef = pointerRef;
  }

  send(
    scope: GiveBackNoteScope, reply: CallToolResult, limit: number | undefined,
    signal: AbortSignal, send: (reply: CallToolResult) => Promise<void>,
  ) {
    const done = this.sending.then(async () => {
      if (signal.aborted) return;
      const delivery = await this.peek(scope, signal).catch(() => null);
      if (signal.aborted) return;
      const note = delivery?.note;
      const inline = note && !this.sent.has(note.id) ? [{
        type: 'text' as const,
        text: this.noteText(note),
        _meta: { 'browser-pact/give-back-note': true },
      }] : [];
      const limited = await limitReply(reply, this.home, limit, inline);
      if (signal.aborted) return;
      await send(limited);
      if (delivery) {
        this.sent.add(delivery.note.id);
        try {
          await this.markRead(delivery.spaceId, delivery.note.id);
          this.sent.delete(delivery.note.id);
        } catch { /* Retry when this note next comes back from the extension. */ }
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
