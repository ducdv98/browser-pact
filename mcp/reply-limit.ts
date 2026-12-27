import { randomUUID } from 'node:crypto';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { text } from './blocks.ts';
import { saveCapture } from './host-file.ts';

export const DEFAULT_REPLY_CHARS = 20_000;
export const MIN_REPLY_CHARS = 1_000;
export const MAX_REPLY_CHARS = 100_000;
const replyPrefix = 'reply-';
const replyLifetimeMs = 7 * 24 * 60 * 60 * 1_000;

export async function cleanOldReplies(home: string, now = Date.now()) {
  const folder = join(home, 'captures');
  const names = await readdir(folder).catch(() => []);
  for (const name of names) {
    if (!name.startsWith(replyPrefix)) continue;
    const path = join(folder, name);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isFile() && info.mtimeMs < now - replyLifetimeMs) {
      // Another Agent may already have removed it.
      await unlink(path).catch(() => undefined);
    }
  }
}

function fileText(value: string) {
  try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
}

function notice(omitted: number, savedTo?: string) {
  const saved = savedTo ? `Full result saved to ${JSON.stringify(savedTo)}.` : 'Full result could not be saved.';
  return `Reply truncated: ${omitted} characters omitted. ${saved}`;
}

function preview(value: string, room: number) {
  const lineEnd = value.lastIndexOf('\n', room - 1);
  // A line end far back would throw most of the preview away.
  if (lineEnd >= room / 2) return value.slice(0, lineEnd + 1);
  // Keep a surrogate pair together when a single line is too long.
  if (/[\uD800-\uDBFF]/.test(value.charAt(room - 1)) && /[\uDC00-\uDFFF]/.test(value.charAt(room))) room--;
  return value.slice(0, room);
}

/** Limit the finished MCP reply, after masking and after any notes have been added. */
export async function limitReply(reply: CallToolResult, home: string, limit = DEFAULT_REPLY_CHARS): Promise<CallToolResult> {
  const texts = reply.content.flatMap((block) => block.type === 'text' ? [block.text] : []);
  const total = texts.reduce((length, value) => length + value.length, 0);
  if (total <= limit) return reply;

  const name = `${replyPrefix}${Date.now()}-${randomUUID()}`;
  const path = join(home, 'captures', name);
  await cleanOldReplies(home);
  let savedTo: string | undefined;
  // A state folder path can itself be longer than a small reply budget.
  if (notice(total, path).length + 1 <= limit) {
    try {
      savedTo = await saveCapture(name, texts.map(fileText).join('\n\n'), home);
    } catch { /* Return the preview even when the captures folder cannot be written. */ }
  }

  // Budget for the largest possible omitted count before choosing the prefix.
  let room = limit - notice(total, savedTo).length;
  let omitted = total;
  const content: CallToolResult['content'] = [];
  for (const block of reply.content) {
    if (block.type !== 'text') {
      content.push(block);
    } else if (block.text.length <= room) {
      content.push(block);
      room -= block.text.length;
      omitted -= block.text.length;
    } else if (room > 0) {
      const prefix = preview(block.text, room);
      if (prefix) content.push({ ...block, text: prefix });
      omitted -= prefix.length;
      room = 0;
    }
  }
  content.push(text(notice(omitted, savedTo)));
  return { ...reply, content };
}
