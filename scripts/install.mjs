#!/usr/bin/env node
// Usage: node scripts/install.mjs [--browser chrome|brave|edge|chromium|firefox] [--home DIR] [--host-dir DIR] [--dev] [--uninstall]
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const { runInstall } = await import('../broker/install.ts');
const result = await runInstall(process.argv.slice(2), {
  platform: process.platform === 'darwin' ? 'darwin' : 'linux',
  userHome: homedir(), env: process.env, checkout: fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, ''),
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
