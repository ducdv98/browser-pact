import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeDurable } from './update-layout.ts';

export interface SwitchRecord {
  from: string;
  to: string;
  switchedAt: number;
}

export interface UpdateState {
  highestSeen?: string;
  /** Failure count per version; two failures mark it bad for good. */
  badVersions: Record<string, number>;
  lastCheckAt: number;
  switch?: SwitchRecord;
}

export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const MAX_BAD_FAILURES = 2;

export function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// A corrupted file is treated as empty, never as permission to apply an update.
export function readUpdateState(home: string): UpdateState {
  const state: UpdateState = { badVersions: {}, lastCheckAt: 0 };
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, 'update.json'), 'utf8'));
    if (!isRecord(parsed)) return state;
    if (typeof parsed.highestSeen === 'string' && VERSION_PATTERN.test(parsed.highestSeen)) state.highestSeen = parsed.highestSeen;
    if (Number.isFinite(parsed.lastCheckAt)) state.lastCheckAt = parsed.lastCheckAt as number;
    if (isRecord(parsed.badVersions)) {
      for (const [version, count] of Object.entries(parsed.badVersions)) {
        if (VERSION_PATTERN.test(version) && Number.isInteger(count)) state.badVersions[version] = count as number;
      }
    }
    const record = parsed.switch;
    if (isRecord(record) && typeof record.from === 'string' && typeof record.to === 'string' &&
        VERSION_PATTERN.test(record.from) && VERSION_PATTERN.test(record.to) && Number.isFinite(record.switchedAt)) {
      state.switch = { from: record.from, to: record.to, switchedAt: record.switchedAt as number };
    }
  } catch {
    // Missing or corrupted: start empty.
  }
  return state;
}

export const writeUpdateState = (home: string, state: UpdateState) =>
  writeDurable(join(home, 'update.json'), JSON.stringify(state, null, 2) + '\n');
