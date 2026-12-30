#!/usr/bin/env node
// Usage: node scripts/firefox-sign-in.mjs [--home DIR] [web address]
import { homedir } from 'node:os';
const { runSignIn } = await import('../broker/firefox-sign-in.ts');
const result = await runSignIn(process.argv.slice(2), { platform: process.platform, userHome: homedir(), env: process.env });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
