import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { text } from '../../mcp/blocks.ts';
import { GiveBackNoteReplies } from '../../mcp/give-back-note.ts';

const scope = { spaceId: 1 };
const page = { content: [text('Page result')] };
const note = { id: 'note-1', text: 'The Person’s words' };
const expected = {
  content: [page.content[0], {
    ...text('Give-back note from the Person:\nThe Person’s words'),
    _meta: { 'browser-pact/give-back-note': true },
  }],
};

test('failed sends and cancelled calls leave the Give-back note available for concurrent results', async () => {
  let unread = true;
  const peeked = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<void>();
  const replies = new GiveBackNoteReplies('', async () => {
    peeked.resolve();
    await lookup.promise;
    return unread ? { spaceId: 1, note } : null;
  }, async () => { unread = false; });
  const responses: CallToolResult[] = [];
  const send = async (reply: CallToolResult) => { responses.push(reply); };
  const controller = new AbortController();
  const live = new AbortController().signal;
  const cancelled = replies.send(scope, page, undefined, controller.signal, send);
  await peeked.promise;
  const failed = replies.send(scope, page, undefined, live, async () => { throw new Error('Send failed'); });
  const rejection = assert.rejects(failed, /Send failed/);
  const successful = Promise.all([
    replies.send(scope, page, undefined, live, send),
    replies.send(scope, page, undefined, live, send),
  ]);
  controller.abort();
  lookup.resolve();
  await Promise.all([cancelled, rejection, successful]);
  assert.deepEqual(responses, [expected, page]);
  assert.equal(unread, false);
});

test('a dropped receipt after a successful send is retried without repeating the note', async () => {
  let unread = true;
  let disconnected = true;
  const replies = new GiveBackNoteReplies('', async () => unread ? { spaceId: 1, note } : null, async () => {
    if (disconnected) throw new Error('Broker disconnected');
    unread = false;
  });
  const responses: CallToolResult[] = [];
  const send = async (reply: CallToolResult) => { responses.push(reply); };
  const live = new AbortController().signal;
  await replies.send(scope, page, undefined, live, send);
  assert.equal(unread, true);
  disconnected = false;
  await replies.send(scope, page, undefined, live, send);
  assert.deepEqual(responses, [expected, page]);
  assert.equal(unread, false);
});
