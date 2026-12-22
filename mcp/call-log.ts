import { appendFileSync, chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

function removeOldLogs(folder: string) {
  for (const name of readdirSync(folder)) {
    if (!/^mcp-\d+\.log$/.test(name)) continue;
    const path = join(folder, name);
    // Another server may remove the same file first.
    const info = statSync(path, { throwIfNoEntry: false });
    if (info && info.mtimeMs < Date.now() - MAX_AGE_MS) rmSync(path, { force: true });
  }
}

/** One JSON line per tool call in `logs/mcp-<pid>.log`. It never takes arguments or results, and never throws. */
export function createCallLog(home: string, agent: string) {
  const folder = join(home, 'logs');
  const path = join(folder, `mcp-${process.pid}.log`);
  let prepared = false;
  let warned = false;

  return function logCall(tool: string, ms: number, outcome: string) {
    const line = JSON.stringify({ time: new Date().toISOString(), agent, tool, ms: Math.round(ms * 10) / 10, outcome });
    try {
      if (!prepared) {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        removeOldLogs(folder);
      }
      appendFileSync(path, line + '\n', { mode: 0o600 });
      // An earlier process with the same id may have left the file with other permissions.
      if (!prepared) chmodSync(path, 0o600);
      prepared = true;
    } catch (error) {
      if (!warned) console.error('The MCP log cannot be written.', error);
      warned = true;
    }
  };
}
