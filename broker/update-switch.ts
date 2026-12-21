import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MANAGED_MARKER, acquireUpdateLock, replaceExtensionFolder, switchCurrent } from './update-layout.ts';
import type { FileMap } from './update-layout.ts';
import { readUpdateState, writeUpdateState } from './update-state.ts';

export const WATCHDOG_WAIT_MS = 60_000;
export const WATCHDOG_LIMIT_MS = 180_000;
const POLL_MS = 5_000;

export function readVersionFiles(home: string, version: string): FileMap {
  const root = join(home, 'versions', version);
  const files = new Map<string, Buffer>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name !== MANAGED_MARKER) {
        files.set(relative(root, path).split('\\').join('/'), readFileSync(path));
      }
    }
  };
  walk(root);
  return files;
}

// Puts the previous version back on both paths, counts a failure against the new one and clears
// the record. Safe to run twice: with no record it does nothing.
export async function rollbackSwitch(home: string) {
  const release = await acquireUpdateLock(home);
  try {
    const state = readUpdateState(home);
    const record = state.switch;
    if (!record) return false;
    await replaceExtensionFolder(home, record.from, readVersionFiles(home, record.from));
    await switchCurrent(home, record.from);
    state.badVersions[record.to] = (state.badVersions[record.to] ?? 0) + 1;
    delete state.switch;
    await writeUpdateState(home, state);
    return true;
  } finally {
    await release();
  }
}

export async function confirmSwitch(home: string) {
  const release = await acquireUpdateLock(home);
  try {
    const state = readUpdateState(home);
    const record = state.switch;
    if (!record) return;
    state.highestSeen = record.to;
    delete state.switch;
    await writeUpdateState(home, state);
    // Keep the new and the previous version; remove the rest.
    const versions = join(home, 'versions');
    for (const name of readdirSync(versions)) {
      if (name === record.to || name === record.from || name.startsWith('.')) continue;
      if (statSync(join(versions, name)).isDirectory() && statSync(join(versions, name, MANAGED_MARKER), { throwIfNoEntry: false })) {
        await rm(join(versions, name), { recursive: true, force: true });
      }
    }
  } finally {
    await release();
  }
}

export const startedFile = (home: string, version: string) => join(home, 'run', `started-${version}`);

// Run by the launcher before the Broker: undoes a switch whose watchdog died.
export async function recoverInterruptedSwitch(options: { home: string; now: () => number }) {
  const record = readUpdateState(options.home).switch;
  if (record && options.now() > record.switchedAt + WATCHDOG_LIMIT_MS) await rollbackSwitch(options.home);
}

// The previous version's Broker runs this detached. It waits for the new Broker to confirm and
// rolls back when it does not.
export async function runUpdateWatchdog(options: {
  home: string;
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
  ready: () => void;
}) {
  const { home, now, sleep } = options;
  const record = readUpdateState(home).switch;
  options.ready();
  if (!record) return;
  for (;;) {
    const current = readUpdateState(home).switch;
    if (!current || current.to !== record.to) return;
    let startedAt = record.switchedAt;
    try {
      startedAt = Math.max(startedAt, Number(readFileSync(startedFile(home, record.to), 'utf8')) || 0);
    } catch {
      // The new Broker has not started yet.
    }
    const deadline = Math.min(startedAt + WATCHDOG_WAIT_MS, record.switchedAt + WATCHDOG_LIMIT_MS);
    if (now() >= deadline) {
      await rollbackSwitch(home);
      return;
    }
    await sleep(POLL_MS);
  }
}

// Starts the previous version's Broker in watchdog mode and waits for its ready line.
export function startWatchdogProcess(options: { home: string; brokerPath: string; execPath?: string }) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(options.execPath ?? process.execPath, [options.brokerPath, '--watchdog'], {
      detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, BROWSER_PACT_HOME: options.home },
    });
    const timer = setTimeout(() => reject(new Error('The watchdog did not start.')), 10_000);
    child.once('error', reject);
    child.stdout.once('data', () => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      resolve();
    });
  });
}

export const realSleep = (milliseconds: number) => delay(milliseconds);
