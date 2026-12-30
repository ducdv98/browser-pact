import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runInstall } from '../../broker/install.ts';
import { EXTENSION_ID, FIREFOX_EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { fakeFirefoxAt, firefoxArchive, firefoxFolders, holdProfile } from './firefox-install-fixtures.ts';
import { releaseArchive } from './g5-fixtures.ts';

const linux = process.platform === 'linux' ? {} : { skip: 'Firefox is supported on Linux only.' };

async function fixture(t: TestContext) {
  const folders = firefoxFolders(t);
  const { home, userHome, checkout, directory } = folders;
  const context = {
    platform: 'linux' as 'linux' | 'darwin', userHome, checkout, releaseArchive: firefoxArchive(),
    env: { BROWSER_PACT_FIREFOX: await fakeFirefoxAt(directory) } as NodeJS.ProcessEnv,
  };
  const run = (...args: string[]) => runInstall(['--home', home, '--browser', 'firefox', ...args], context);
  const chrome = (...args: string[]) => runInstall(['--home', home, '--browser', 'chrome', ...args], context);
  const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
  const tree = (folder: string) => existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).sort() : [];
  return { ...folders, context, run, chrome, json, tree };
}

test('installs for Firefox: the native host manifest, the browser-pact profile and the setting', linux, async (t) => {
  const { run, home, userHome, manifest, json, checkout, context } = await fixture(t);
  const everyday = join(userHome, '.mozilla/firefox/abc.default');
  mkdirSync(everyday, { recursive: true });
  writeFileSync(join(everyday, 'prefs.js'), 'the Person’s');
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(json(manifest), {
    name: NATIVE_HOST_NAME, description: 'browser-pact broker', path: join(home, 'bin/browser-pact-broker'),
    type: 'stdio', allowed_extensions: [FIREFOX_EXTENSION_ID],
  });
  const profile = lstatSync(join(home, 'firefox-profile'));
  assert.ok(profile.isDirectory());
  assert.equal(profile.mode & 0o777, 0o700);
  assert.deepEqual(json(join(home, 'settings.json')), { browser: 'firefox', firefoxPath: context.env.BROWSER_PACT_FIREFOX });
  assert.ok(existsSync(join(home, 'extension-firefox/release.json')));
  assert.deepEqual(json(join(checkout, '.mcp.json')).mcpServers['browser-pact'].env, { BROWSER_PACT_HOME: home });
  assert.match(result.stdout, /npm run firefox:sign-in/);
  assert.match(result.stdout, /npm run doctor -- --browser firefox/);
  assert.doesNotMatch(result.stdout, /chrome:\/\/extensions/);
  assert.deepEqual(readdirSync(everyday), ['prefs.js']);
  assert.equal(readFileSync(join(everyday, 'prefs.js'), 'utf8'), 'the Person’s');
});

test('running it again keeps the profile and settings and brings back a missing Firefox extension', linux, async (t) => {
  const { run, home, json } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  writeFileSync(join(home, 'firefox-profile/cookies.sqlite'), 'signed in');
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ browser: 'firefox', autoUpdate: false }));
  // What an update from a release without Firefox support leaves.
  rmSync(join(home, 'extension-firefox'), { recursive: true });
  const again = await run();
  assert.equal(again.exitCode, 0, again.stderr);
  assert.ok(existsSync(join(home, 'extension-firefox/manifest.json')));
  assert.equal(readFileSync(join(home, 'firefox-profile/cookies.sqlite'), 'utf8'), 'signed in');
  assert.equal(json(join(home, 'settings.json')).autoUpdate, false);
});

for (const [name, foreign] of [
  ['another program', { name: NATIVE_HOST_NAME, path: '/opt/other/host', type: 'stdio', allowed_extensions: ['other@example'] }],
  ['another state folder', {
    name: NATIVE_HOST_NAME, description: 'browser-pact broker', path: process.execPath, type: 'stdio',
    allowed_extensions: [FIREFOX_EXTENSION_ID],
  }],
] as const) {
  test(`refuses to replace a native host manifest of ${name}, and writes nothing`, linux, async (t) => {
    const { run, home, manifest, checkout } = await fixture(t);
    mkdirSync(dirname(manifest), { recursive: true });
    writeFileSync(manifest, JSON.stringify(foreign));
    const result = await run();
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Refused: .*was not written by this installation/);
    assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), foreign);
    assert.equal(existsSync(home), false);
    assert.deepEqual(readdirSync(checkout), []);
    const removal = await run('--uninstall');
    assert.equal(removal.exitCode, 0, removal.stderr);
    assert.ok(existsSync(manifest));
  });
}

test('refuses the state folder of a Chrome installation and leaves that installation as it was', linux, async (t) => {
  const { run, chrome, home, hostDir, manifest, tree, checkout } = await fixture(t);
  assert.equal((await chrome('--host-dir', hostDir)).exitCode, 0);
  const snapshot = () => [tree(home), tree(hostDir), readFileSync(join(home, 'settings.json'), 'utf8'),
    readFileSync(join(checkout, '.mcp.json'), 'utf8')];
  const before = snapshot();
  const result = await run();
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Refused: .*--home/);
  assert.equal(existsSync(manifest), false);
  assert.deepEqual(snapshot(), before);
  const removal = await run('--uninstall');
  assert.equal(removal.exitCode, 0, removal.stderr);
  assert.deepEqual(snapshot(), before);
});

test('beside a Chrome installation, Firefox gets its own state folder and MCP server name', linux, async (t) => {
  const { context, directory, run, hostDir, checkout, home, json } = await fixture(t);
  const other = join(directory, 'chrome-state');
  assert.equal((await runInstall(['--home', other, '--host-dir', hostDir], context)).exitCode, 0);
  const chromeServer = json(join(checkout, '.mcp.json')).mcpServers['browser-pact'];
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  const servers = json(join(checkout, '.mcp.json')).mcpServers;
  assert.deepEqual(servers['browser-pact'], chromeServer);
  assert.equal(servers['browser-pact-firefox'].env.BROWSER_PACT_HOME, home);
  assert.match(result.stdout, /claude mcp add --scope user browser-pact-firefox --/);
  assert.equal((await run('--uninstall')).exitCode, 0);
  assert.deepEqual(json(join(checkout, '.mcp.json')).mcpServers, { 'browser-pact': chromeServer });
  assert.ok(existsSync(join(hostDir, `${NATIVE_HOST_NAME}.json`)));
  assert.ok(existsSync(join(other, 'extension/release.json')));
});

test('the Chrome installer refuses the state folder of a Firefox installation', linux, async (t) => {
  const { run, chrome, hostDir, home, json } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const result = await chrome('--host-dir', hostDir);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Refused: .*Firefox.*--uninstall --browser firefox/s);
  assert.equal(existsSync(hostDir), false);
  assert.equal(json(join(home, 'settings.json')).browser, 'firefox');
  // Once Firefox is removed, the folder can serve Chrome, whose Agents must not look for Firefox.
  assert.equal((await run('--uninstall')).exitCode, 0);
  assert.equal((await chrome('--host-dir', hostDir)).exitCode, 0);
  assert.equal(json(join(home, 'settings.json')).browser, undefined);
  assert.equal(JSON.parse(readFileSync(join(hostDir, `${NATIVE_HOST_NAME}.json`), 'utf8')).allowed_origins[0],
    `chrome-extension://${EXTENSION_ID}/`);
});

test('uninstall removes what was installed and keeps the browser-pact profile', linux, async (t) => {
  const { run, home, manifest, checkout } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const result = await run('--uninstall');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(existsSync(manifest), false);
  for (const name of ['extension', 'extension-firefox', 'versions', 'current', 'bin', 'token']) {
    assert.equal(existsSync(join(home, name)), false, name);
  }
  assert.equal(existsSync(join(checkout, '.mcp.json')), false);
  assert.ok(existsSync(join(home, 'firefox-profile')));
  assert.match(result.stdout, /Kept your data in .*firefox-profile/);
});

test('refuses a browser-pact profile that is not a folder of the state folder', linux, async (t) => {
  const { run, home, userHome, manifest } = await fixture(t);
  const everyday = join(userHome, '.mozilla/firefox/abc.default');
  mkdirSync(everyday, { recursive: true });
  mkdirSync(home);
  symlinkSync(everyday, join(home, 'firefox-profile'));
  const result = await run();
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Refused: .*firefox-profile/);
  assert.equal(existsSync(manifest), false);
  assert.deepEqual(readdirSync(everyday), []);
});

test('refuses to uninstall while Firefox has the browser-pact profile open', linux, async (t) => {
  const { run, home, manifest } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  await holdProfile(t, join(home, 'firefox-profile'), ['--profile', join(home, 'firefox-profile')]);
  const result = await run('--uninstall');
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Refused: .*Close/);
  assert.ok(existsSync(manifest));
  assert.ok(existsSync(join(home, 'extension-firefox')));
});

test('refuses what Firefox support cannot take', linux, async (t) => {
  const { run, context, home, directory } = await fixture(t);
  const profile = await run('--user-data-dir', join(directory, 'profile'));
  assert.match(profile.stderr, /Refused: .*--user-data-dir/);
  context.releaseArchive = releaseArchive();
  assert.match((await run()).stderr, /Refused: .*Firefox extension/);
  context.platform = 'darwin';
  assert.match((await run()).stderr, /Refused: .*Linux/);
  assert.equal(existsSync(home), false);
});

test('a Chrome install does not look at settings it cannot read, and a Firefox install refuses them', linux, async (t) => {
  const { run, chrome, home, hostDir, manifest } = await fixture(t);
  mkdirSync(home);
  writeFileSync(join(home, 'settings.json'), 'not JSON');
  assert.match((await run()).stderr, /Refused: .*settings\.json is not valid JSON/);
  assert.equal(existsSync(manifest), false);
  const result = await chrome('--host-dir', hostDir);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(readFileSync(join(home, 'settings.json'), 'utf8'), 'not JSON');
});

test('a development install for Firefox takes the checkout and its Firefox build', linux, async (t) => {
  const { run, checkout, manifest, home } = await fixture(t);
  for (const folder of ['broker', 'mcp', 'dist/extension']) mkdirSync(join(checkout, folder), { recursive: true });
  writeFileSync(join(checkout, 'broker/broker.ts'), 'console.log("fixture Broker");');
  writeFileSync(join(checkout, 'mcp/server.ts'), 'console.log("fixture MCP");');
  writeFileSync(join(checkout, 'dist/extension/manifest.json'), '{}');
  const unbuilt = await run('--dev');
  assert.match(unbuilt.stderr, /Refused: The extension is not built/);
  assert.equal(existsSync(manifest), false);
  mkdirSync(join(checkout, 'dist/extension-firefox'));
  writeFileSync(join(checkout, 'dist/extension-firefox/manifest.json'), '{}');
  const result = await run('--dev');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).allowed_extensions[0], FIREFOX_EXTENSION_ID);
  assert.ok(existsSync(join(home, 'bin/broker.mjs')));
});

test('a default uninstall refuses a Firefox installation and says which one removes it', linux, async (t) => {
  const { run, chrome, home, manifest, tree, checkout } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const before = [tree(home), tree(checkout), readFileSync(manifest, 'utf8')];
  const result = await chrome('--uninstall');
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes(`--uninstall --browser firefox --home ${home}`), result.stderr);
  assert.deepEqual([tree(home), tree(checkout), readFileSync(manifest, 'utf8')], before);
});

test('no uninstall of a Firefox installation runs while its Firefox is open', linux, async (t) => {
  const { run, chrome, home, tree } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  await holdProfile(t, join(home, 'firefox-profile'), ['--profile', join(home, 'firefox-profile')]);
  const before = tree(home);
  for (const uninstall of [run, chrome]) assert.notEqual((await uninstall('--uninstall')).exitCode, 0);
  assert.deepEqual(tree(home), before);
});

test('Firefox uninstall removes only what browser-pact wrote from a folder it shares', linux, async (t) => {
  const { run, home } = await fixture(t);
  const theirs = ['bin/their-tool', 'run/their.pid', 'versions-of-theirs', 'share/data'];
  for (const path of theirs) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), 'theirs');
  }
  assert.equal((await run()).exitCode, 0);
  assert.equal((await run('--uninstall')).exitCode, 0);
  for (const path of theirs) assert.equal(readFileSync(join(home, path), 'utf8'), 'theirs', path);
  for (const path of ['bin/browser-pact-broker', 'bin/recover.mjs', 'token', 'update.json', 'current', 'versions', '.firefox-installation']) {
    assert.equal(existsSync(join(home, path)), false, path);
  }
});

test('Firefox uninstall touches nothing in a folder where nothing was installed', linux, async (t) => {
  const { run, home, tree } = await fixture(t);
  for (const path of ['bin/their-tool', 'run/broker.sock', 'token', 'update.json']) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), 'theirs');
  }
  const before = tree(home);
  assert.equal((await run('--uninstall')).exitCode, 0);
  assert.deepEqual(tree(home), before);
});

test('the Chrome installer refuses a Firefox installation whose native host manifest is elsewhere', linux, async (t) => {
  const { run, chrome, hostDir, directory } = await fixture(t);
  assert.equal((await run('--host-dir', join(directory, 'elsewhere'))).exitCode, 0);
  const result = await chrome('--host-dir', hostDir);
  assert.match(result.stderr, /Refused: .*Firefox/);
  assert.equal(existsSync(hostDir), false);
});

test('the Chrome installer does not replace the MCP server of a Firefox installation', linux, async (t) => {
  const { context, directory, run, hostDir, checkout } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const config = readFileSync(join(checkout, '.mcp.json'), 'utf8');
  const other = join(directory, 'chrome-state');
  const refused = await runInstall(['--home', other, '--host-dir', hostDir], context);
  assert.match(refused.stderr, /Refused: .*\.mcp\.json.*--no-mcp-config/);
  assert.equal(existsSync(other), false);
  assert.equal(existsSync(hostDir), false);
  assert.equal(readFileSync(join(checkout, '.mcp.json'), 'utf8'), config);
  assert.equal((await runInstall(['--home', other, '--host-dir', hostDir, '--no-mcp-config'], context)).exitCode, 0);
});

test('refuses a BROWSER_PACT_FIREFOX that names no program, and keeps a relative one as absolute', linux, async (t) => {
  const { run, context, home, manifest, json } = await fixture(t);
  const fake = context.env.BROWSER_PACT_FIREFOX!;
  for (const path of ['/nonexistent/firefox', 'firefox', dirname(fake)]) {
    context.env.BROWSER_PACT_FIREFOX = path;
    assert.match((await run()).stderr, /Refused: .*BROWSER_PACT_FIREFOX/, path);
  }
  assert.equal(existsSync(home), false);
  assert.equal(existsSync(manifest), false);
  context.env.BROWSER_PACT_FIREFOX = relative(process.cwd(), fake);
  assert.equal((await run()).exitCode, 0);
  assert.equal(json(join(home, 'settings.json')).firefoxPath, fake);
});

for (const browser of ['firefox', 'chrome']) {
  test(`refuses a .mcp.json link that leads nowhere before writing anything (${browser})`, linux, async (t) => {
    const { context, home, hostDir, checkout, directory } = await fixture(t);
    symlinkSync(join(directory, 'gone/mcp.json'), join(checkout, '.mcp.json'));
    const result = await runInstall(['--home', home, '--host-dir', hostDir, '--browser', browser], context);
    assert.match(result.stderr, /Refused: .*\.mcp\.json/);
    assert.equal(existsSync(home), false);
    assert.equal(existsSync(hostDir), false);
  });
}

test('INSTALL.md states rules that the Firefox steps can keep, and commands that npm passes on', () => {
  const text = readFileSync(new URL('../../INSTALL.md', import.meta.url), 'utf8');
  const rules = text.slice(text.indexOf('## Rules'), text.indexOf('## 1.'));
  assert.match(rules, /--home/);
  assert.match(rules, /Firefox 7/);
  const home = '--home "$HOME/.browser-pact-firefox"';
  for (const command of [
    `npm run install:host -- --browser firefox ${home}`, `npm run firefox:sign-in -- ${home}`,
    `npm run doctor -- --browser firefox ${home}`, `npm run install:host -- --uninstall --browser firefox ${home}`,
  ]) assert.ok(text.includes(command), command);
  assert.doesNotMatch(text, /npm run [\w:-]+ --\w/);
});
