import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { createSpace, waitFor } from './g1-tools.ts';
import script from './gnome-session.manual.ts';
import { lendSetting } from './gnome-setting.ts';
import { withHarness } from './harness.ts';
import { runManualScript } from './manual-script.ts';

const wayland = process.env.E2E_OZONE_PLATFORM === 'wayland';

test('the focus guard changes the setting of a GNOME Wayland session only, and gives it back', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gnome-session-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (wayland) {
    const { read, giveBack } = lendSetting();
    await giveBack();
    const before = read();
    // The script for the Person's real session, with a Person who always agrees. The scene goes on while it asks.
    const lines: string[] = [];
    const verdict = await runManualScript(script, 'gnome-session', {
      directory, print: (line) => lines.push(line),
      ask: async (_question, signal) => {
        if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 6_000));
        return 'y';
      },
    });
    assert.equal(verdict, 'pass', lines.join('\n'));
    const { measurements } = JSON.parse(readFileSync(join(directory, 'gnome-session.json'), 'utf8'));
    assert.deepEqual(Object.keys(measurements), Object.keys(script.points));
    assert.equal(read(), before);
    return;
  }
  // Anywhere else the Broker must not even ask for the setting.
  const called = join(directory, 'called');
  writeFileSync(join(directory, 'gsettings'), `#!/bin/sh\n: > '${called}'\n`, { mode: 0o700 });
  const { PATH } = process.env;
  process.env.PATH = `${directory}:${PATH}`;
  try {
    await withHarness({}, async (harness) => {
      await createSpace(harness, 0, 'Not on GNOME', `${harness.urls.main}/`);
      assert.equal(existsSync(called), false);
    });
  } finally {
    process.env.PATH = PATH;
  }
});

test('a Space that an Agent gets back after a browser restart opens behind too', async () => {
  const setting = wayland ? lendSetting() : undefined;
  try {
    await withHarness({}, async (harness) => {
      const { spaceId } = await createSpace(harness, 0, 'Comes back', `${harness.urls.main}/`);
      // The checkpoint is written shortly after the Space opens.
      await waitFor(() => harness.person.extension.evaluate<{ spaces: { id: number | null }[] } | null>(
        "chrome.storage.local.get('spaceCheckpoint').then(result => result.spaceCheckpoint ?? null)",
      ), (saved) => saved?.spaces.some(({ id }) => id === spaceId) === true, 'The Space should be saved');
      const before = setting?.calls().length ?? 0;
      await harness.restartBrowser();
      const space = await waitFor(async () => {
        const list = await harness.callTool(0, 'spaces_list');
        return typeof list === 'object' ? (list as { spaces: SpaceSummary[] }).spaces.find((item) => item.spaceId === spaceId) : undefined;
      }, Boolean, 'The Agent should get its Space back');
      assert.ok(space?.windowId);
      assert.equal((await harness.person.window(space.windowId)).focused, false);
      if (setting) assert.ok(setting.calls().slice(before).some((call) => call.endsWith(' strict')), 'It should open under the guard');
    });
  } finally {
    await setting?.giveBack();
  }
});
