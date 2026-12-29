import { summarizeRequests } from './receipt.ts';
import type { NetRecord, TabState } from './browser-driver.ts';

/** How many requests and console messages are kept for a tab. */
export const NETWORK_LIMIT = 400;
export const CONSOLE_LIMIT = 400;
const IN_FLIGHT_GRACE_MS = 150;

/** Requests that have started and not finished, counted finished 150 ms after their response. */
export function inFlight(state: TabState): number {
  const now = performance.now();
  let count = 0;
  for (const record of state.net.values()) {
    if (record.finishedAt !== undefined || record.failure !== undefined) continue;
    if (record.respondedAt !== undefined && now - record.respondedAt >= IN_FLIGHT_GRACE_MS) continue;
    if (/^(data|blob):/.test(record.url) || record.type === 'WebSocket' || record.type === 'EventSource') continue;
    count += 1;
  }
  return count;
}

export function requestedSince(state: TabState, since: number) {
  return [...state.net.values()].some((record) => record.startedAt >= since);
}

/** When a tool last acted on the page, or its last request started, answered or ended. */
export function lastActivity(state: TabState, actedAt: number): number {
  let last = actedAt;
  for (const { startedAt, respondedAt = 0, finishedAt = 0 } of state.net.values() as Iterable<NetRecord>) {
    last = Math.max(last, startedAt, respondedAt, finishedAt);
  }
  return last;
}

export function requestSummary(state: TabState, since: number, until = Infinity) {
  return summarizeRequests([...state.net.values()].filter((record) => record.startedAt < until), { startedAt: since });
}
