import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { CallToolResult, TextContent } from '@modelcontextprotocol/sdk/types.js';
import { text } from './blocks.ts';
import { openFolder, saveCapture } from './host-file.ts';

export const DEFAULT_REPLY_CHARS = 20_000;
export const MIN_REPLY_CHARS = 1_000;
export const MAX_REPLY_CHARS = 100_000;
const replyPrefix = 'reply-';
const replyLifetimeMs = 7 * 24 * 60 * 60 * 1_000;

export async function cleanOldReplies(home: string, now = Date.now()) {
  let folder: ReturnType<typeof openFolder> | undefined;
  try {
    folder = openFolder(join(await realpath(home), 'captures'));
    folder.within((base) => {
      for (const name of readdirSync(base)) {
        if (!name.startsWith(replyPrefix)) continue;
        const path = join(base, name);
        try {
          const info = lstatSync(path);
          if (info.isFile() && info.mtimeMs < now - replyLifetimeMs) unlinkSync(path);
        } catch { /* Another Agent may already have removed the file. */ }
      }
    });
  } catch { /* Cleanup requires a real, readable captures folder. */ }
  finally {
    folder?.close();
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
  const lineLength = value.lastIndexOf('\n', room - 1) + 1;
  // A line end far back would throw most of the preview away.
  if (lineLength >= room / 2) return value.slice(0, lineLength);
  // Keep a surrogate pair together when a single line is too long.
  if (/[\uD800-\uDBFF]/.test(value.charAt(room - 1)) && /[\uDC00-\uDFFF]/.test(value.charAt(room))) room--;
  return value.slice(0, room);
}

/** Keep the Person's words inline, with any overflow file containing only the ordinary result. */
export async function limitReply(
  reply: CallToolResult, home: string, limit = DEFAULT_REPLY_CHARS, inline: readonly TextContent[] = [],
): Promise<CallToolResult> {
  const texts = reply.content.flatMap((block) => block.type === 'text' ? [block.text] : []);
  const total = texts.reduce((length, value) => length + value.length, 0);
  const reserved = inline.reduce((length, block) => length + block.text.length, 0);
  const resultBudget = Math.max(0, limit - reserved);
  if (total <= resultBudget) return inline.length ? { ...reply, content: [...reply.content, ...inline] } : reply;

  const name = `${replyPrefix}${Date.now()}-${randomUUID()}`;
  const path = join(home, 'captures', name);
  const saveNoticeLength = notice(total, path).length;
  // A small maxChars can be shorter than the note itself. Leave enough for the
  // file notice too, up to the minimum ordinary reply budget.
  const budget = inline.length ? Math.max(resultBudget, Math.min(MIN_REPLY_CHARS, saveNoticeLength + 1)) : resultBudget;
  if (total <= budget) return { ...reply, content: [...reply.content, ...inline] };
  await cleanOldReplies(home);
  let savedTo: string | undefined;
  // A state folder path can itself be longer than a small reply budget.
  if (saveNoticeLength + 1 <= budget) {
    try {
      savedTo = await saveCapture(name, texts.map(fileText).join('\n\n'), home);
    } catch { /* Return the preview even when the captures folder cannot be written. */ }
  }

  // Budget for the largest possible omitted count before choosing the prefix.
  let room = budget - notice(total, savedTo).length;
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
  content.push(...inline, text(notice(omitted, savedTo)));
  return { ...reply, content };
}
