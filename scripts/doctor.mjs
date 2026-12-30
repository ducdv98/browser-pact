#!/usr/bin/env node
// Usage: node scripts/doctor.mjs [--browser chrome|brave|edge|chromium|firefox] [--home DIR] [--host-dir DIR]
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const { runDoctor } = await import('../broker/doctor.ts');
const result = await runDoctor(process.argv.slice(2), {
  platform: process.platform, nodeVersion: process.versions.node, userHome: homedir(), env: process.env,
  checkout: fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, ''),
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
