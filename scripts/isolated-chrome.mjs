#!/usr/bin/env node
// Usage: node scripts/isolated-chrome.mjs <name> [--browser chrome|brave|edge|chromium] [--headless] [--url URL]
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const { runIsolated, IsolatedRefusal } = await import('./isolated-chrome.ts');
try {
  await runIsolated(process.argv.slice(2), {
    platform: process.platform, userHome: homedir(), env: process.env,
    checkout: fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, ''),
  });
} catch (error) {
  if (!(error instanceof IsolatedRefusal)) throw error;
  console.error(`Refused: ${error.message}`);
  process.exitCode = 1;
}
