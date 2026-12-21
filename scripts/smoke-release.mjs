#!/usr/bin/env node
// Usage: node scripts/smoke-release.mjs <tarball>
const { smokeReleaseFile } = await import('./smoke-release.ts');
const [archive] = process.argv.slice(2);
if (!archive) throw new Error('Usage: smoke-release.mjs <tarball>');
const { ready } = await smokeReleaseFile(archive);
console.log(`Release ${ready.extensionVersion} started: extension ready (${ready.layout}).`);
