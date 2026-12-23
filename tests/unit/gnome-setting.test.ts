import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gnomeSessionProblem } from '../e2e/gnome-setting.ts';

const helper = fileURLToPath(new URL('../e2e/gnome-setting.ts', import.meta.url));

/** A desktop of one file, with commands that stand in for gsettings, gdbus and Chrome. */
function desktop(t: TestContext, { value = 'smart', shell = true } = {}) {
  const folder = mkdtempSync('/tmp/bp-desktop-');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  const file = join(folder, 'value');
  writeFileSync(file, value);
  const command = (name: string, ...lines: string[]) => writeFileSync(join(bin, name), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o700 });
  // Like the real one, it finds the settings through HOME.
  command('gsettings', `[ "$HOME" = '${folder}' ] || exit 1`,
    `[ "$2 $3" = 'org.gnome.desktop.wm.preferences focus-new-windows' ] || exit 1`, 'case "$1" in',
    `get) echo "'$(cat '${file}')'" ;;`, `set) printf %s "$4" | tr -d "'" > '${file}' ;;`, '*) exit 1 ;;', 'esac');
  command('gdbus', `echo '(${shell},)'`);
  command('google-chrome', 'exit 0');
  return {
    bin, value: () => readFileSync(file, 'utf8'),
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: folder, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME',
    } as NodeJS.ProcessEnv,
  };
}

/** A script that has lent the setting, while its Broker holds it at strict. */
async function lending(t: TestContext, env: NodeJS.ProcessEnv, end = '', start = '') {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { execFileSync } from 'node:child_process';
    import { lendSetting } from ${JSON.stringify(helper)};
    const setting = lendSetting();
    ${start}
    const before = setting.read();
    // As the harness does, the Broker gets another home folder.
    const broker = { env: { PATH: process.env.PATH, HOME: '/nowhere' } };
    execFileSync('gsettings', ['set', 'org.gnome.desktop.wm.preferences', 'focus-new-windows', 'strict'], broker);
    console.log(JSON.stringify({ folder: process.env.PATH.split(':')[0], before, during: setting.read(), calls: setting.calls() }));
    ${end}
    setInterval(() => {}, 1000);
  `], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  const exited = once(child, 'exit');
  const [text] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) }) as [Buffer];
  return { child, exited, seen: JSON.parse(String(text)) as { folder: string; before: string; during: string; calls: string[] } };
}

async function until(done: () => boolean, what: string) {
  for (let attempt = 0; !done(); attempt++) {
    assert.ok(attempt < 200, what);
    await delay(50);
  }
}

test('the Broker changes the setting of the session through the lent command, and each call is written down', async (t) => {
  const { env, value } = desktop(t);
  const { exited, seen } = await lending(t, env, 'await setting.giveBack(); process.exit(0);');
  assert.deepEqual({ before: seen.before, during: seen.during, calls: seen.calls }, {
    before: "'smart'", during: "'strict'", calls: ['set org.gnome.desktop.wm.preferences focus-new-windows strict'],
  });
  assert.deepEqual(await exited, [0, null]);
  assert.equal(value(), 'smart');
  assert.equal(existsSync(seen.folder), false);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'] as const) {
  test(`the setting comes back when the script ends with ${signal}, also when the Broker changes it afterwards`, async (t) => {
    const { env, bin, value } = desktop(t);
    const { child, exited, seen } = await lending(t, env);
    child.kill(signal);
    assert.deepEqual(await exited, [null, signal]);
    await until(() => value() === 'smart', 'The setting should come back');
    execFileSync(join(bin, 'gsettings'), ['set', 'org.gnome.desktop.wm.preferences', 'focus-new-windows', 'strict'], { env });
    await until(() => value() === 'smart', 'A late change should be undone too');
    await until(() => !existsSync(seen.folder), 'The folder should go');
  });
}

test('a Person who already has strict gets smart only when the script goes on, and strict afterwards', async (t) => {
  const { env, value } = desktop(t, { value: 'strict' });
  const { exited, seen } = await lending(t, env, 'await setting.giveBack(); process.exit(0);',
    'const lent = setting.read(); setting.useSmart(); if (lent !== "\'strict\'") process.exit(3);');
  assert.equal(seen.before, "'smart'");
  assert.deepEqual(await exited, [0, null]);
  assert.equal(value(), 'strict');
});

test('only a real GNOME Wayland session will do, and the reason says what to change', (t) => {
  const { env, value } = desktop(t);
  assert.equal(gnomeSessionProblem(env, 'linux'), undefined);
  for (const [changes, reason, platform] of [
    [{}, /not Linux/, 'darwin'],
    [{ XDG_SESSION_TYPE: 'x11' }, /x11.*Wayland at the login screen/],
    [{ XDG_SESSION_TYPE: 'tty', WAYLAND_DISPLAY: undefined }, /tty.*not over SSH/],
    [{ XDG_CURRENT_DESKTOP: 'KDE' }, /KDE/],
    [{ GSETTINGS_BACKEND: 'keyfile' }, /test session/],
    [{ PATH: '/nowhere' }, /apt install/],
    [{ E2E_CHROME_BIN: '/nowhere/chrome' }, /Install Google Chrome/],
  ] as [NodeJS.ProcessEnv, RegExp, string?][]) {
    assert.match(gnomeSessionProblem({ ...env, ...changes }, platform ?? 'linux') ?? 'no problem', reason);
  }
  assert.match(gnomeSessionProblem(desktop(t, { shell: false }).env, 'linux') ?? '', /GNOME Shell does not run/);
  assert.equal(value(), 'smart');
});
