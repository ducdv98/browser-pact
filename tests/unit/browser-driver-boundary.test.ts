import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { sep } from 'node:path';
import { test } from 'node:test';
import { CDP_KNOWN_METHODS } from '../../extension/src/background/cdp-known-methods.ts';

const mcpRoot = new URL('../../mcp/', import.meta.url);
const chromeTools = new Set(['advanced-tools.ts', 'record-tool.ts', 'recording-renderer.ts']);

test('only the Chrome driver and Chrome-only tools name Chrome protocol commands or events', () => {
  const domains = new Set([...CDP_KNOWN_METHODS].map((method) => method.split('.')[0]));
  const qualifiedName = /\b([A-Z][A-Za-z0-9]*)\.[a-z][A-Za-z0-9]*\b/g;
  const violations: string[] = [];
  for (const entry of readdirSync(mcpRoot, { recursive: true, encoding: 'utf8' })) {
    const file = entry.replaceAll(sep, '/');
    if (file.startsWith('chrome/') || chromeTools.has(file) || !/\.(ts|js|mjs|html|sh)$/.test(file)) continue;
    const lines = readFileSync(new URL(file, mcpRoot), 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      for (const [name, domain] of line.matchAll(qualifiedName)) {
        if (domains.has(domain)) violations.push(`${file}:${index + 1}: ${name}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('Chrome imports are confined to the driver, Chrome tools, server composition and compatibility entry points', () => {
  // The unchanged unit tests use these Chrome entry points. Shared code must avoid importing through them.
  const compatibilityEntries = new Set(['engine.ts', 'emulation.ts', 'keys.ts', 'tool-call.ts']);
  const chromeImporters = new Set([...chromeTools, ...compatibilityEntries, 'server.ts']);
  const moduleReference = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)(['"`])(\.{1,2}\/[^'"`\r\n]+)\1/g;
  const violations: string[] = [];
  for (const root of [mcpRoot, new URL('../../shared/', import.meta.url)]) {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const file = path.replaceAll(sep, '/');
      if (!/\.(?:[cm]?[jt]sx?|html|sh)$/.test(file)) continue;
      const importer = new URL(file, root);
      if (root === mcpRoot && (file.startsWith('chrome/') || chromeImporters.has(file))) continue;
      const source = readFileSync(importer, 'utf8');
      for (const [, , specifier] of source.matchAll(moduleReference)) {
        const { pathname } = new URL(specifier, importer);
        if (!pathname.startsWith(mcpRoot.pathname)) continue;
        const entry = pathname.slice(mcpRoot.pathname.length);
        if (entry.startsWith('chrome/') || compatibilityEntries.has(entry)) {
          violations.push(`${root === mcpRoot ? 'mcp' : 'shared'}/${file} imports ${specifier}`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});
