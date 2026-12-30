import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInstall } from '../../broker/install.ts';
import { buildRelease } from '../../scripts/build-release.ts';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { readTar } from '../../shared/tar.ts';
import { VERSION } from '../../shared/version.ts';
import { sha256, tarFixture } from '../unit/g5-fixtures.ts';
import { centre, controlSite } from './control-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

const updateBroker = fileURLToPath(new URL('../fixtures/firefox/update-broker.ts', import.meta.url));

/** A release of this source, installed into the harness's state folder, and one Agent on a Space from it. */
async function installed(t: TestContext, broker?: string) {
  const work = await mkdtemp(join(tmpdir(), 'bp-release-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const { tarballPath } = await buildRelease({ outputDir: work, tag: `v${VERSION}` });
  const archive = await readFile(tarballPath);
  const site = await controlSite(t);
  const harness = await firefoxHarness(t, { installed: { broker } });
  const home = harness.stateFolder;
  await mkdir(join(work, 'checkout'));
  async function install() {
    const result = await runInstall(['--home', home, '--host-dir', join(work, 'hosts'), '--no-mcp-config'],
      { platform: 'linux', userHome: work, env: {}, checkout: join(work, 'checkout'), releaseArchive: archive });
    assert.equal(result.exitCode, 0, result.stderr);
  }
  await install();
  async function start() {
    const agent = await harness.agent('Claude Code');
    return async <T = any>(name: string, args: Record<string, unknown> = {}) => {
      const reply = await agent.call(name, args);
      assert.equal(reply.isError, false, `${name}: ${reply.text}`);
      return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
    };
  }
  return { archive, site, harness, home, install, start };
}

/** The ref of the page's own button, which a Snapshot lists before those of its frames. */
const button = (snapshot: string) => snapshot.split('\n').find((line) => line.includes('"Button"'))!.match(/@\d+/)![0];

const commandLine = (pid: number) => readFile(`/proc/${pid}/cmdline`, 'utf8');

test('an installed release drives Firefox with its own Session holder and extension', { timeout: 150_000 }, async (t) => {
  const s = await installed(t);
  const call = await s.start();
  const { tabId } = await call<{ tabId: number }>('spaces_create', { name: 'Released', url: s.site.url });
  await s.site.loaded();
  await s.site.shield('up');
  const { holder } = await s.harness.processes();
  assert.match(await commandLine(holder), /\/versions\/[\d.]+\/firefox\/session-holder\.mjs/);
  // What the bundled servers send to the page as source has to work there.
  const target = button(await call<string>('browser_snapshot', { tabId }));
  assert.match(await call<string>('browser_snapshot', { tabId, root: '#scroller' }), /./);
  await call('browser_click', { tabId, target, button: 'left', clickCount: 1 });
  assert.ok((await s.site.settled()).log.includes('top click'));
  await call('browser_wait', { tabId, selector: '#drag' });
  await call('browser_evaluate', { tabId, expression: 'console.log("from the release", document.title)' });
  assert.match(JSON.stringify(await call('browser_console', { tabId })), /from the release/);
  await call('browser_screenshot', { tabId, format: 'png' });
  assert.equal((await call('browser_run', { tabId, script: 'return await evaluate("document.title")' })).result, 'controls');
});

test('without its extension folder, as after an update from an earlier release, a release says to run the installer again', { timeout: 150_000 }, async (t) => {
  const s = await installed(t);
  // The updater of a release from before Firefox support writes no folder for Firefox.
  await rm(join(s.home, 'extension-firefox'), { recursive: true });
  const agent = await s.harness.agent('Claude Code');
  const reply = await agent.call('spaces_list', {});
  assert.equal(reply.isError, true, reply.text);
  assert.match(reply.text, /extension-firefox is missing.*run the browser-pact installer again/i);
  assert.equal(s.harness.seen.get('/person'), undefined, 'Firefox was started');

  await s.install();
  const call = await s.start();
  await call('spaces_create', { name: 'Repaired', url: s.site.url });
  await s.site.loaded();
  await s.site.shield('up');
});

/** The same release under a later version number, as the updater would download it. */
async function laterRelease(archive: Buffer, version: string) {
  const files = new Map((await readTar(archive)).filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.bytes!]));
  const manifest = JSON.parse(files.get('manifest.json')!.toString());
  files.delete('manifest.json');
  for (const path of ['extension/manifest.json', 'extension-firefox/manifest.json']) {
    files.set(path, Buffer.from(JSON.stringify({ ...JSON.parse(files.get(path)!.toString()), version })));
  }
  manifest.version = version;
  manifest.files = Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)]));
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  return tarFixture([...files].map(([path, bytes]) => ({ path, bytes })));
}

test('an update leaves Firefox running and Agents able to continue', { timeout: 150_000 }, async (t) => {
  const s = await installed(t, updateBroker);
  const later = '99.0.0';
  await writeFile(join(s.home, 'settings.json'), JSON.stringify({ browser: 'firefox' }));
  await mkdir(join(s.home, 'test-release'));
  await writeFile(join(s.home, 'test-release/version'), later);
  await writeFile(join(s.home, 'test-release/tarball'), await laterRelease(s.archive, later));
  const call = await s.start();
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Updated', url: s.site.url });
  const { tabId, spaceId } = space;
  await s.site.loaded();
  await s.site.shield('up');
  const before = await s.harness.processes();
  // An update waits until no Agent holds a Space.
  await call('space_release', { spaceId });
  await writeFile(join(s.home, 'test-release/due'), '');

  const state = async () => JSON.parse(await readFile(join(s.home, 'update.json'), 'utf8'));
  const deadline = Date.now() + 40_000;
  for (;;) {
    const update = await state();
    if (await readlink(join(s.home, 'current')) === `versions/${later}` && !update.switch) {
      assert.equal(update.highestSeen, later);
      assert.deepEqual(update.badVersions, {});
      break;
    }
    assert.ok(Date.now() < deadline, `the update did not finish: ${JSON.stringify(update)}`);
    await delay(100);
  }
  const after = await s.harness.processes();
  assert.deepEqual([after.browser, after.holder], [before.browser, before.holder]);
  assert.notEqual(after.broker, before.broker);

  // The new extension has the Space, unowned as after any reload.
  const listed = (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces;
  assert.deepEqual(listed.map((entry) => [entry.spaceId, entry.name, entry.windowId, entry.tabs[0]?.tabId]),
    [[spaceId, 'Updated', space.windowId, tabId]]);
  // As in Chrome, the Person assigns a Space that its Agent had released before the reload.
  await assert.rejects(call('space_claim', { spaceId }), /requires the Person to assign control/);
  s.site.log.length = 0;
  const next = await call<{ tabId: number }>('spaces_create', { name: 'Afterwards', url: s.site.url });
  await s.site.loaded();
  await s.site.shield('up');
  const target = button(await call<string>('browser_snapshot', { tabId: next.tabId }));
  s.site.log.length = 0;
  await firefoxPerson(t).click(centre(s.site.place('button')));
  assert.ok(!(await s.site.settled()).log.includes('top click'), 'the Shield of the new extension is not up');
  await call('browser_click', { tabId: next.tabId, target, button: 'left', clickCount: 1 });
  assert.ok((await s.site.settled()).log.includes('top click'));
});
