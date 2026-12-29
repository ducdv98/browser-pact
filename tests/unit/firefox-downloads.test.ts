import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Downloads } from '../../extension/src/background/downloads.ts';

Object.assign(globalThis, { chrome: { downloads: { onCreated: { addListener() {} } } } });

function fixture(control: string) {
  const tab = { space: { summary: { spaceId: 3, control } } };
  const downloads = new Downloads({ byTab: (id: number) => id === 1 ? tab : undefined } as never);
  const begin = (download: string, tabId = 1) => downloads.report(
    { t: 'firefox.download', download, state: 'in_progress', tabId, url: 'https://page.test/file', filename: 'file.txt' });
  const end = (download: string, filename?: string) => downloads.report(
    { t: 'firefox.download', download, state: 'complete', bytes: 1, ...(filename === undefined ? {} : { filename }) });
  const states = async () => (await downloads.list(3)).downloads.map((entry) => (entry as { state: string }).state);
  return { begin, end, states };
}

test('only a download of a tab that is in a Space which the Agent drives is listed', async () => {
  for (const [control, listed] of [['AGENT_CONTROL', 1], ['AGENT_PAUSED', 1], ['USER_CONTROL', 0]] as const) {
    const { begin, states } = fixture(control);
    begin('one');
    begin('two', 2);
    assert.equal((await states()).length, listed, control);
  }
});

test('a download is complete, and can be saved, only with the absolute path of its file', async () => {
  const { begin, end, states } = fixture('AGENT_CONTROL');
  for (const [download, path] of [['none', undefined], ['relative', 'file.txt'], ['whole', '/home/x/file.txt']] as const) {
    begin(download);
    end(download, path);
  }
  assert.deepEqual(await states(), ['interrupted', 'interrupted', 'complete']);
});
