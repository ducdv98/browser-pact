#!/usr/bin/env node
// Usage: node scripts/verify-release.mjs <vX.Y.Z> <tarball> <bundle>
const { verifyReleaseFiles } = await import('./verify-release.ts');
const [tag, tarball, bundle] = process.argv.slice(2);
if (!tag || !tarball || !bundle) throw new Error('Usage: verify-release.mjs vX.Y.Z <tarball> <bundle>');
const { manifest } = await verifyReleaseFiles(tarball, bundle, tag);
console.log(`Verified browser-pact ${manifest.version}.`);
