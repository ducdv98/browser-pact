import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** A tool result that carries several content blocks (text and images) instead of one JSON value. */
export class Blocks {
  readonly blocks: CallToolResult['content'];
  constructor(blocks: CallToolResult['content']) { this.blocks = blocks; }
}

export const text = (value: string) => ({ type: 'text' as const, text: value });
export const json = (value: unknown) => text(JSON.stringify(value, null, 1));
