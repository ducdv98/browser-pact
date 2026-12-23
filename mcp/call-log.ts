import { closeSync, fchmodSync, mkdirSync, openSync, readdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { ERROR_CODES } from '../shared/protocol.ts';

const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const outcomes = new Set<string>([...ERROR_CODES, 'SCRIPT_ERROR', 'STEP_LIMIT']);

function removeOldLogs(folder: string) {
  for (const name of readdirSync(folder)) {
    if (!/^mcp-\d+\.log$/.test(name)) continue;
    const path = join(folder, name);
    try {
      if (statSync(path).mtimeMs < Date.now() - MAX_AGE_MS) rmSync(path);
    } catch {
      // Another server may have removed it first. An old log that stays does not stop the new one.
    }
  }
}

/** One JSON line per tool call in `logs/mcp-<pid>.log`. It never takes arguments or results, and never throws. */
export function createCallLog(home: string, agent: string) {
  const folder = join(home, 'logs');
  const path = join(folder, `mcp-${process.pid}.log`);
  let pruned = false;
  let warned = false;

  return function logCall(tool: string, ms: number, code?: string) {
    const outcome = code === undefined ? 'ok' : outcomes.has(code) ? code : 'ERROR';
    const line = JSON.stringify({ time: new Date().toISOString(), agent, tool, ms: Math.round(ms * 10) / 10, outcome });
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!pruned) {
        pruned = true;
        removeOldLogs(folder);
      }
      const file = openSync(path, 'a', 0o600);
      try {
        // An earlier process with the same id may have left the file with other permissions.
        fchmodSync(file, 0o600);
        writeSync(file, line + '\n');
      } finally {
        closeSync(file);
      }
    } catch (error) {
      if (!warned) console.error('The MCP log cannot be written.', error);
      warned = true;
    }
  };
}
