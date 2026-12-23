import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PINNED_CHROME_VERSION } from '../../shared/chrome-version.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));

// Documents a Person reads, with the headings and phrases each one must keep.
// To cover a new document, add a line here. Every Markdown file below also gets the link and command checks.
const required: Record<string, { sections: string[]; phrases?: RegExp[] }> = {
  'README.md': {
    sections: [
      'How control works', 'Install', 'Platforms and browsers', 'What an Agent can and cannot do',
      'Privacy', 'Updates', 'Uninstall', 'Known limitations', 'Documents', 'Licence',
    ],
    phrases: [/developer mode must stay on/i, /!\[[^\]]+\]\([^)]+\)/, /\]\(docs\/Technical%20specification\.md\)/, /\bMIT\b/,
      /\]\(SECURITY\.md\)/, /\]\(CONTRIBUTING\.md\)/],
  },
  'INSTALL.md': {
    sections: [
      'Rules', '1. Check the requirements', '3. Install', '4. Ask the Person for the one manual step',
      '6. Wait for doctor', 'Removing it',
    ],
    phrases: [/developer mode must stay on/i],
  },
  'SECURITY.md': {
    sections: ['Report a vulnerability', 'Supported versions', 'Threat model', 'Out of scope', 'Verify a release'],
    phrases: [/\/security\/advisories\/new\)/, /gh attestation verify/, /node scripts\/verify-release\.mjs/],
  },
  'CONTRIBUTING.md': {
    sections: ['Feature freeze', 'Requirements', 'Build', 'Unit tests', 'End-to-end tests', 'Test rules', 'Gates', 'Licence'],
    phrases: [/npm run test:e2e -- \S+\.test\.ts/, /npm run check:g5/, /\]\(LICENSE\)/, /\]\(SECURITY\.md\)/],
  },
};
const documents = globSync(['*.md', 'docs/**/*.md'], { cwd: repo }).map((path) => path.replaceAll('\\', '/')).sort();

const scripts: Record<string, string> = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts;
const npmBuiltIns = new Set(['ci', 'install', 'uninstall', 'exec', 'ls', 'audit', 'version']);
const scriptShortcuts = new Set(['test', 'start', 'stop', 'restart']);

const fence = /^ *(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ *\1[`~]* *$/gm;
const withoutFences = (text: string) => text.replace(fence, '');
const withoutCode = (text: string) => withoutFences(text).replace(/(`+)[^`]+\1/g, 'code');

function headings(text: string) {
  return [...withoutFences(text).matchAll(/^#{1,6} +(.+?)(?: +#+)? *$/gm)].map((match) => match[1]);
}

// The ids GitHub gives to headings.
function anchors(text: string) {
  const seen = new Map<string, number>();
  return new Set(headings(text).map((heading) => {
    const id = heading.toLowerCase().replace(/\]\([^)]*\)/g, '').replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replaceAll(' ', '-');
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return count ? `${id}-${count}` : id;
  }));
}

function links(text: string) {
  const prose = withoutCode(text);
  return [
    ...prose.matchAll(/\]\(\s*<([^>\n]+)>/g),
    ...prose.matchAll(/\]\(\s*([^\s)<]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g),
    ...prose.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm),
    ...prose.matchAll(/\b(?:href|src)=["']([^"']+)["']/g),
  ].map((match) => match[1]);
}

/** Relative links of one document that lead nowhere. */
function brokenLinks(path: string, text: string) {
  return links(text).filter((link) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link)) return false;
    if (!URL.canParse(link, 'https://example.com') || /%(?![\da-f]{2})/i.test(link)) return true;
    const [address, anchor] = link.split('#').map(decodeURIComponent);
    const file = address.split('?')[0];
    const target = file ? posix.join(dirname(path), file) : path;
    if (link.startsWith('/') || target.startsWith('../') || !existsSync(join(repo, target))) return true;
    if (!anchor || !target.endsWith('.md')) return false;
    return !anchors(file ? readFileSync(join(repo, target), 'utf8') : text).has(anchor);
  });
}

/** Commands in code that name a missing npm script or script file. */
function brokenCommands(text: string) {
  const code = [
    ...[...text.matchAll(fence)].map((match) => match[2]),
    ...[...withoutFences(text).matchAll(/(`+)([^`]+)\1/g)].map((match) => match[2]),
  ].join('\n').replace(/\\\n/g, ' ');
  const npmCommand = /\bnpm\s+(?:--?[\w-]+\s+)*(?:(run|run-script)\s+)?(?:--?[\w-]+\s+)*([\w:][\w:.-]*)/g;
  const npm = [...code.matchAll(npmCommand)].filter(([, run, name]) => (
    run || scriptShortcuts.has(name) ? !Object.hasOwn(scripts, name) : !npmBuiltIns.has(name)
  ));
  const node = [...code.matchAll(/\bnode +((?:[\w.-]+\/)+[\w.-]+\.[cm]?[jt]s)\b/g)]
    .filter(([, file]) => !existsSync(join(repo, file)));
  return [...npm, ...node].map(([command]) => command);
}

for (const [path, { sections, phrases = [] }] of Object.entries(required)) {
  test(`${path} has the sections a reader needs`, () => {
    const text = readFileSync(join(repo, path), 'utf8');
    const found = headings(text);
    assert.deepEqual(sections.filter((section) => !found.includes(section)), [], 'Missing sections');
    for (const phrase of phrases) assert.match(text, phrase);
  });
}

for (const path of documents) {
  test(`${path} has working links and commands`, () => {
    const text = readFileSync(join(repo, path), 'utf8');
    assert.deepEqual({ links: brokenLinks(path, text), commands: brokenCommands(text) }, { links: [], commands: [] });
  });
}

test('the documents publish no email address', () => {
  // The message names the line, not the address, so that a failure does not publish it in a CI log.
  const found = documents.flatMap((path) => readFileSync(join(repo, path), 'utf8').split('\n').flatMap((line, index) => (
    /(?<![\w.+-])(?!git@)[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}\b/i.test(line) ? [`${path}:${index + 1}`] : []
  )));
  assert.deepEqual(found, []);
});

test('CONTRIBUTING names only the pinned Chrome version', () => {
  const versions = readFileSync(join(repo, 'CONTRIBUTING.md'), 'utf8').match(/\b\d+\.\d+\.\d+\.\d+\b/g);
  assert.deepEqual([...new Set(versions)], [PINNED_CHROME_VERSION]);
});

test('the link check finds missing files and headings and ignores code and other sites', () => {
  const text = [
    '# One thing', '## Same', '## Same',
    '[ok](INSTALL.md) [ok](docs/Technical%20specification.md#security) [ok](#one-thing) [ok](#same-1)',
    '[site](https://example.com/none.md) `[code](none.md)`', '```md', '[fenced](none.md)', '# Not a heading', '```',
    '[bad](none.md) ![bad](docs/none.png "Title") [bad](#not-a-heading) [bad](INSTALL.md#none) [bad](../outside.md)',
    '<img src="none.png" alt="">', '[ref]: missing.md', "[bad](titled.md 'Title') [bad](<two words.md>) [bad](bad%ZZ.md)",
    '````md', '```md', '[fenced](none.md)', '```', '````', '[ok](INSTALL.md?plain=1#rules)',
  ].join('\n');
  assert.deepEqual(brokenLinks('README.md', text), [
    'two words.md', 'none.md', 'docs/none.png', '#not-a-heading', 'INSTALL.md#none', '../outside.md', 'titled.md', 'bad%ZZ.md',
    'missing.md', 'none.png',
  ]);
  assert.deepEqual(brokenLinks('docs/PRD.md', '[ok](../README.md) [bad](README.md)'), ['README.md']);
});

test('the command check finds unknown npm scripts and script files, only in code', () => {
  const text = [
    'Any npm command works. Run `npm ci`, `npm test`, `npm run doctor -- --browser brave` or `node scripts/doctor.mjs`.',
    'Not `npm run nothing`, `npm start`, `npm instal` or `node scripts/none.mjs`.',
    '```sh', 'npm run --if-present build', 'npm --silent run typecheck',
    'npm run gone', 'npm \\', '  run split', '```',
  ].join('\n');
  assert.deepEqual(brokenCommands(text), [
    'npm run gone', 'npm    run split', 'npm run nothing', 'npm start', 'npm instal', 'node scripts/none.mjs',
  ]);
});
