import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const site = join(repo, 'site');
const source = 'https://github.com/ducdv98/browser-pact';
const read = (name: string) => readFileSync(join(site, name), 'utf8');
const html = () => read('index.html');
const addresses = (text: string) => [...text.matchAll(/\s(?:href|src|poster|srcset|action|data)="([^"]*)"/g)].map((match) => match[1]);

test('the site links to install, source, security policy and releases', () => {
  const found = addresses(html());
  for (const address of ['#install', `${source}/blob/main/README.md#install`, source, `${source}/blob/main/SECURITY.md`, `${source}/releases`]) {
    assert.ok(found.includes(address), address);
  }
});

test('every link of the site leads somewhere', () => {
  const broken = addresses(html()).filter((address) => {
    if (address.startsWith('#')) return !html().includes(`id="${address.slice(1)}"`);
    if (!/^[a-z][a-z\d+.-]*:|^\//i.test(address)) return !existsSync(join(site, address));
    if ([source, `${source}/releases`, `${source}/issues`].includes(address)) return false;
    const [, path, heading] = /^\/blob\/main\/([^#]+)(?:#(.+))?$/.exec(address.replace(source, '')) ?? [];
    if (!address.startsWith(source) || !path || !existsSync(join(repo, path))) return true;
    return heading !== undefined && !new RegExp(`^#+ ${heading.replaceAll('-', ' ')}$`, 'im').test(readFileSync(join(repo, path), 'utf8'));
  });
  assert.deepEqual(broken, []);
});

test('the site can load only its own files', () => {
  assert.match(html(), /<meta http-equiv="Content-Security-Policy" content="default-src 'self'; [^"]*connect-src 'none'/);
  assert.doesNotMatch(html(), /<script(?![^>]*\ssrc=)|<style|\sstyle=|\son\w+=/, 'The policy would block inline code');
  for (const name of readdirSync(site).filter((file) => /\.(css|js)$/.test(file))) {
    assert.doesNotMatch(read(name), /\/\/[\w-]+\.|@import|\bfetch\b|sendBeacon|XMLHttpRequest|WebSocket|cookie|Storage/, name);
  }
});

test('the site is published only when a maintainer starts it', () => {
  const workflow = readFileSync(join(repo, '.github/workflows/site.yml'), 'utf8');
  assert.match(workflow, /^on:\n  workflow_dispatch:\n\npermissions:/m);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /path: site\n/);
  for (const [, version] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(version, /^[0-9a-f]{40}$/);
});
