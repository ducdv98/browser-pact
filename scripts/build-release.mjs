#!/usr/bin/env node
// Usage: node scripts/build-release.mjs <vX.Y.Z> [output folder]
import { fileURLToPath } from 'node:url';
const { buildRelease } = await import('./build-release.ts');
const [tag, outputDir = fileURLToPath(new URL('../dist/release/', import.meta.url))] = process.argv.slice(2);
if (!tag) throw new Error('Usage: build-release.mjs vX.Y.Z [output folder]');
const { tarballPath } = await buildRelease({ outputDir, tag });
console.log(tarballPath);
