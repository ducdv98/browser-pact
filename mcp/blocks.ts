import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** A tool result that carries several content blocks (text and images) instead of one JSON value. */
export class Blocks {
  readonly blocks: CallToolResult['content'];
  readonly isError: boolean;
  /** Why the work failed, for the call log. A failed script has a code without being an error reply. */
  readonly code?: string;
  constructor(blocks: CallToolResult['content'], isError = false, code?: string) {
    this.blocks = blocks;
    this.isError = isError;
    this.code = code;
  }
}

export const text = (value: string) => ({ type: 'text' as const, text: value });
export const json = (value: unknown) => text(JSON.stringify(value, null, 1));
