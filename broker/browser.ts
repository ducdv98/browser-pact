import { execFileSync } from 'node:child_process';
import { readlinkSync } from 'node:fs';
import type { BrowserIdentity } from '../shared/protocol.ts';

export function parentBrowser(): BrowserIdentity {
  let executable: string;
  try {
    if (process.platform === 'linux') {
      executable = readlinkSync(`/proc/${process.ppid}/exe`);
    } else if (process.platform === 'darwin') {
      executable = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'comm='], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } else {
      return { key: 'unknown' };
    }
  } catch {
    return { key: 'unknown' };
  }

  const path = executable.toLowerCase();
  if (/(?:^|\/)(?:brave(?: browser)?(?:-[\w ]+)?)(?:\.app\/|$)/.test(path)) {
    return { key: 'brave', name: 'Brave' };
  }
  if (/(?:^|\/)(?:msedge|microsoft-edge|microsoft edge)(?:[- ][\w ]+)?(?:\.app\/|$)/.test(path)) {
    return { key: 'edge', name: 'Microsoft Edge' };
  }
  if (/(?:^|\/)chromium(?:-browser)?(?:\/|\.app\/|$)/.test(path)) {
    return { key: 'chromium', name: 'Chromium' };
  }
  if (/(?:^|\/)(?:chrome|google-chrome|google chrome)(?:[- ][\w ]+)?(?:\.app\/|$)/.test(path)) {
    return { key: 'chrome', name: 'Google Chrome' };
  }
  if (/(?:^|\/)firefox(?:-bin|-esr)?$/.test(path)) return { key: 'firefox', name: 'Firefox' };
  return { key: 'unknown' };
}
