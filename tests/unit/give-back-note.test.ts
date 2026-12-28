import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GiveBackNotes } from '../../extension/src/background/give-back-notes.ts';
import type { Agent, Space } from '../../extension/src/background/spaces.ts';
import { text } from '../../mcp/blocks.ts';
import { GiveBackNoteReplies } from '../../mcp/give-back-note.ts';

const scope = { spaceId: 1 };
const page = { content: [text('Page result')] };
const note = { id: 'note-1', text: 'The Person’s words' };
const authorize = async () => ({ id: 'delivery-1', expiresAt: Date.now() + 1_000 });
const expected = {
  content: [page.content[0], {
    ...text('Give-back note from the Person:\nThe Person’s words'),
    _meta: { 'browser-pact/give-back-note': true },
  }],
};

const liveSpace = (spaceId: number, windowId: number, createdAt: number) =>
  ({ summary: { spaceId, createdAt }, windowId }) as Space;

function sessionStorage(t: TestContext) {
  let stored = {};
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { storage: { session: {
    async get() { return structuredClone(stored); },
    async set(value: object) { stored = structuredClone(value); },
  } } } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
}

test('worker recovery retains notes only for the same live Space, even when an ID is reused', async (t) => {
  sessionStorage(t);
  const before = new GiveBackNotes();
  const unchanged = liveSpace(1, 2, 3);
  const furtherAway = liveSpace(4, 5, 6);
  const saved = liveSpace(7, 8, 9);
  for (const space of [unchanged, furtherAway, saved]) {
    before.edit(space, 'Unread before recovery.');
    before.sendDraft(space.summary.spaceId);
    before.edit(space, 'Draft before recovery.');
  }
  await before.peek(saved.summary.spaceId);

  const after = new GiveBackNotes();
  await after.restore([unchanged, liveSpace(4, 10, 6)]);
  assert.equal(after.draft(1), 'Draft before recovery.');
  assert.deepEqual((await after.peek(1)).map(({ text }) => text), ['Unread before recovery.']);
  for (const id of [4, 7]) {
    assert.equal(after.draft(id), '');
    assert.deepEqual(await after.peek(id), []);
  }
});

test('acknowledging an authorized batch leaves any later Give-back note unread', async (t) => {
  sessionStorage(t);
  const notes = new GiveBackNotes();
  const space = liveSpace(1, 2, 3);
  const agent: Agent = { t: 'agent', agentKey: 'owner', agentName: 'Owner', connected: true };
  notes.edit(space, 'First');
  notes.sendDraft(1);
  const [first] = await notes.peek(1);
  const delivery = notes.authorize(1, first.id, agent);
  assert.ok(delivery);
  notes.edit(space, 'Second');
  notes.sendDraft(1);
  await notes.finish(1, delivery.id, agent, true);
  assert.deepEqual((await notes.peek(1)).map(({ text }) => text), ['Second']);
  assert.equal(notes.hasUnread(1), true);
});

test('one successful result delivers the entire unread batch in order', async () => {
  const second = { id: 'note-2', text: 'A follow-up from the Person' };
  let notes = [note, second];
  const replies = new GiveBackNoteReplies('', async () => notes.length ? { spaceId: 1, notes } : null, authorize,
    async () => { notes = []; });
  const responses: CallToolResult[] = [];
  const send = async (reply: CallToolResult) => { responses.push(reply); };
  const live = new AbortController().signal;
  await replies.send(scope, page, undefined, live, send);
  await replies.send(scope, page, undefined, live, send);
  assert.deepEqual(responses, [{
    content: [...expected.content, {
      ...text('Give-back note from the Person:\nA follow-up from the Person'),
      _meta: { 'browser-pact/give-back-note': true },
    }],
  }, page]);
});

test('a result being prepared drops the unread batch if Assign changes the Owner', async () => {
  const preparing = Promise.withResolvers<void>();
  const assigned = Promise.withResolvers<void>();
  let finished = false;
  const replies = new GiveBackNoteReplies('', async () => ({ spaceId: 1, notes: [note] }),
    async () => {
      preparing.resolve();
      await assigned.promise;
      return null;
    }, async () => { finished = true; });
  const responses: CallToolResult[] = [];
  const result = replies.send(scope, page, undefined, new AbortController().signal, async (reply) => {
    responses.push(reply);
  });
  await Promise.race([preparing.promise, result]);
  assigned.resolve();
  await result;
  assert.deepEqual(responses, [page]);
  assert.equal(finished, false);
});

test('failed sends and cancelled calls leave the Give-back note available for concurrent results', async () => {
  let unread = true;
  const peeked = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<void>();
  const replies = new GiveBackNoteReplies('', async () => {
    peeked.resolve();
    await lookup.promise;
    return unread ? { spaceId: 1, notes: [note] } : null;
  }, authorize, async (_spaceId, _deliveryId, delivered) => { if (delivered) unread = false; });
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
  const replies = new GiveBackNoteReplies('', async () => unread ? { spaceId: 1, notes: [note] } : null, authorize, async () => {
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
