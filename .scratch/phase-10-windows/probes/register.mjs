// PROTOTYPE (throwaway): registers the echo host for Chrome and Edge, for the current user only.
//   node register.mjs <extension id> [<extension id> ...]
//   node register.mjs --remove
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { report, start } from './common.mjs';

const name = 'dev.browser_pact.probe';
const keys = ['Google\\Chrome', 'Microsoft\\Edge'].map((browser) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${name}`);
// A space in the folder name, because user names have them.
const folder = join(homedir(), '.bp probe host');
const ids = process.argv.slice(2);
start('register');
if (ids[0] === '--remove') {
  for (const key of keys) try { execFileSync('reg', ['delete', key, '/f']); } catch { /* not there */ }
  rmSync(folder, { recursive: true, force: true });
  report('removed', folder);
} else {
  if (!ids.length || !ids.every((id) => /^[a-p]{32}$/.test(id))) throw new Error('Pass the 32-letter extension id.');
  mkdirSync(folder, { recursive: true });
  const launcher = join(folder, 'host.bat');
  writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${fileURLToPath(new URL('./host.mjs', import.meta.url))}" %*\r\n`);
  const manifest = join(folder, `${name}.json`);
  writeFileSync(manifest, JSON.stringify({ name, description: 'probe', path: launcher, type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`) }, null, 2));
  for (const key of keys) execFileSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f']);
  report('registered for Chrome and Edge', manifest);
}
