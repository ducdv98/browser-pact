import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { json, text } from '../../mcp/blocks.ts';
import { cleanOldReplies, limitReply } from '../../mcp/reply-limit.ts';

async function temporaryHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'reply-limit-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test('keeps a Give-back note whole in the reply when the page result spills to a file', async (t) => {
  const home = await temporaryHome(t);
  const page = 'Page content '.repeat(400);
  const note = text('Give-back note from the Person:\n' + 'n'.repeat(2_000));
  const reply = await limitReply({ content: [text(page)] }, home, 1_000, [note]);
  assert.deepEqual(reply.content.at(-2), note);
  const notice = reply.content.at(-1);
  assert.ok(notice?.type === 'text');
  const saved = /Full result saved to (".*")\.$/.exec(notice.text);
  assert.ok(saved);
  assert.equal(await readFile(JSON.parse(saved[1]), 'utf8'), page);
});

test('keeps a short ordinary result inline beside a Give-back note larger than maxChars', async (t) => {
  const home = await temporaryHome(t);
  const result = text('42');
  const note = text('Give-back note from the Person:\n' + 'n'.repeat(2_000));
  assert.deepEqual(await limitReply({ content: [result] }, home, 1_000, [note]), { content: [result, note] });
});

test('a reply keeps the receipt and whole snapshot lines, and saves every text block', async (t) => {
  const home = await temporaryHome(t);
  const receipt = { clicked: 'Save order' };
  const snapshot = 'Title: Orders\n' + '  - row "Pending"\n'.repeat(100) + '  - row "Last order"';
  const late = 'The page navigated after the action.';
  const image = { type: 'image' as const, data: 'AQID', mimeType: 'image/png' };
  const full = { content: [json(receipt), text(snapshot), image, text(late)] };
  const reply = await limitReply(full, home, 1_000);
  const [receiptBlock, preview, imageBlock, notice] = reply.content;
  assert.deepEqual(receiptBlock, json(receipt));
  assert.deepEqual(imageBlock, image);
  assert.equal(preview.type, 'text');
  assert.ok(preview.text.length > 700);
  assert.ok(snapshot.startsWith(preview.text));
  assert.ok(preview.text.endsWith('\n'));
  assert.equal(notice.type, 'text');
  assert.ok(JSON.stringify(receipt).length + preview.text.length + notice.text.length <= 1_000);
  const saved = /^Reply truncated: (\d+) characters omitted\. Full result saved to (".*")\.$/.exec(notice.text);
  assert.ok(saved);
  assert.equal(Number(saved[1]), snapshot.length - preview.text.length + late.length);
  const path: string = JSON.parse(saved[2]);
  assert.equal(dirname(path), join(home, 'captures'));
  assert.match(path, /\/reply-\d+-[\w-]+$/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(await readFile(path, 'utf8'), [JSON.stringify(receipt, null, 2), snapshot, late].join('\n\n'));
  assert.deepEqual(full.content, [json(receipt), text(snapshot), image, text(late)]);
});

test('an oversized error is still limited if the full result cannot be saved', async (t) => {
  const home = await temporaryHome(t);
  await writeFile(join(home, 'captures'), 'a file in the way');
  const error = 'BAD_REQUEST: ' + '🚧'.repeat(600);
  const reply = await limitReply({ isError: true, content: [text(error)] }, home, 1_000);
  assert.equal(reply.isError, true);
  const [preview, notice] = reply.content;
  assert.equal(preview.type, 'text');
  assert.equal(notice.type, 'text');
  assert.ok(preview.text.length + notice.text.length <= 1_000);
  assert.ok(preview.text.startsWith('BAD_REQUEST: 🚧'));
  assert.ok(preview.text.isWellFormed());
  assert.equal(notice.text, `Reply truncated: ${error.length - preview.text.length} characters omitted. Full result could not be saved.`);
});

test('only saved reply files older than seven days are deleted, including on the next save', async (t) => {
  const home = await temporaryHome(t);
  const folder = join(home, 'captures');
  const cutoff = new Date('2026-12-20T00:00:00Z');
  const now = Date.parse('2026-12-27T00:00:00Z');
  await cleanOldReplies(home, now); // A new state folder has no captures yet.
  const kept = ['capture-1.png', 'trace-1.json', 'reply-at-cutoff', 'reply-new'];
  await mkdir(folder);
  await mkdir(join(folder, 'reply-directory'));
  for (const [name, mtime] of [
    ['reply-old', cutoff.getTime() - 1_000], ['reply-at-cutoff', cutoff.getTime()], ['reply-new', now],
    ['capture-1.png', cutoff.getTime() - 1_000], ['trace-1.json', cutoff.getTime() - 1_000],
  ] as const) {
    const file = join(folder, name);
    await writeFile(file, name);
    await utimes(file, new Date(mtime), new Date(mtime));
  }
  await utimes(join(folder, 'reply-directory'), new Date(0), new Date(0));
  await cleanOldReplies(home, now);
  assert.deepEqual((await readdir(folder)).sort(), [...kept, 'reply-directory'].sort());

  const another = join(folder, 'reply-old-again');
  await writeFile(another, 'old reply');
  await utimes(another, new Date(0), new Date(0));
  const atLimit = { content: [text('a'.repeat(20_000))] };
  assert.deepEqual(await limitReply(atLimit, home), atLimit);
  assert.equal(await readFile(another, 'utf8'), 'old reply');
  await limitReply({ content: [text('a'.repeat(20_001))] }, home);
  await assert.rejects(stat(another), { code: 'ENOENT' });
});

test('a short first line before a very long one does not shrink the preview to that line', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'reply-limit-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const value = `CDP_ERROR: the page answered\n${'x'.repeat(5_000)}`;
  const { content } = await limitReply({ content: [{ type: 'text', text: value }] }, home, 1_000);
  const [first] = content;
  assert.ok(first.type === 'text' && first.text.length > 500 && value.startsWith(first.text));
});

test('the preview uses a whole line when it fills exactly half the available space', async (t) => {
  const home = await temporaryHome(t);
  await writeFile(join(home, 'captures'), 'a file in the way');
  const firstLine = 'a'.repeat(463) + '\n';
  const value = firstLine + 'b'.repeat(1536);
  // A 73-character notice leaves 928 characters available for text.
  const { content } = await limitReply({ content: [text(value)] }, home, 1_001);
  assert.deepEqual(content[0], text(firstLine));
});

test('reply cleanup leaves files alone when captures is a directory symlink', async (t) => {
  const home = await temporaryHome(t);
  const target = join(home, 'linked-folder');
  const old = join(target, 'reply-old');
  await mkdir(target);
  await writeFile(old, 'old reply');
  await utimes(old, new Date(0), new Date(0));
  await symlink(target, join(home, 'captures'), 'dir');

  await cleanOldReplies(home);
  assert.equal(await readFile(old, 'utf8'), 'old reply');
  await limitReply({ content: [text('x'.repeat(2_000))] }, home, 1_000);
  assert.equal(await readFile(old, 'utf8'), 'old reply');
});
