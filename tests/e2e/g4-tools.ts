import assert from 'node:assert/strict';
import { stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { inspectOverlay, overlayHook } from './g3-tools.ts';
import type { Harness, PersonPage } from './g3-tools.ts';
import { missingFeature } from './placeholder.ts';

type RequestRow = { requestId: string; method: string; url: string; status: number; ms: number };
type ClosedStep = { title: string; requests: RequestRow[] };

export async function demoShop(harness: Harness, run: (url: string) => Promise<void>) {
  const path = new URL('../../demo/shop/server.ts', import.meta.url);
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') missingFeature('Demo shop server');
    throw error;
  });
  assert.ok(info.isFile());
  const { startDemoShop } = await import(path.href);
  const shop: { url: string; close(): Promise<void> } = await startDemoShop({ port: 0 });
  try {
    await run(new URL(shop.url).origin);
  } finally {
    await shop.close();
  }
}

export async function openG4Page(harness: Harness, name: string, url: string) {
  const tab = await openPage(harness, name, url);
  return {
    ...tab,
    report: {
      start: (title: string, fields: Record<string, unknown> = {}) => tab.action('report', { action: 'start', title, ...fields }),
      step: (step: string, fields: Record<string, unknown> = {}) =>
        tab.action<{ closedStep?: ClosedStep }>('report', { action: 'step', step, ...fields }),
      note: (fields: Record<string, unknown>) => tab.action('report', { action: 'note', ...fields }),
      update: (fields: Record<string, unknown>) => tab.action('report', { action: 'update', ...fields }),
      get: () => tab.action<{ markdown: string; report: { steps: ClosedStep[] } }>('report', { action: 'get' }),
      export: (dir?: string) => tab.action<{ dir: string }>('report', { action: 'export', dir }),
    },
    record: {
      start: (fields: { live?: boolean; maxMinutes?: number } = {}) =>
        tab.action<{ recording: string }>('record', { action: 'start', ...fields }),
      stop: () => tab.action<{ recording: string }>('record', { action: 'stop' }),
      status: () => tab.action<{ active: boolean; recording?: string; frames: number; bytes: number }>('record', { action: 'status' }),
      export: (recording: string, format?: 'html' | 'mp4' | 'gif') =>
        tab.action<{ path: string }>('record', { action: 'export', recording, format }),
    },
  };
}

export type G4Page = Awaited<ReturnType<typeof openG4Page>>;

export async function navigate(tab: G4Page, url: string) {
  await tab.action('navigate', { url });
  await waitFor(() => tab.page.evaluate('location.href'), (value) => value === url, `Navigate to ${url}`);
}

export async function waitForRequest(tab: G4Page, path: string, status: number) {
  await waitFor(() => tab.action<{ requests: RequestRow[] }>('network', { urlIncludes: path }),
    ({ requests }) => requests.some((request) => request.status === status),
    `Capture the ${status} response from ${path}`);
}

export function requestByPath(step: ClosedStep | undefined, path: string, status: number) {
  assert.ok(step, 'Opening the next report step should return the completed step');
  const request = step.requests.find(({ url, status: actual }) => new URL(url).pathname === path && actual === status);
  assert.ok(request?.requestId, `Expected a captured ${status} request to ${path}: ${JSON.stringify(step.requests)}`);
  assert.ok(request.ms >= 0);
  return request.requestId;
}

export function overlayVisible(page: PersonPage, name: string) {
  return overlayHook(page, name).then((node) => node
    ? inspectOverlay<boolean>(page, node.nodeId, 'function () { return this.checkVisibility({ opacityProperty: true, visibilityProperty: true }); }')
    : false);
}

export const stateFolder = (harness: Harness) => join(harness.directory, 'browser-pact-home');

export async function timeline(harness: Harness, recording: string) {
  const root = join(stateFolder(harness), 'recordings', recording);
  const data: { frames: { file: string; ms: number }[]; actions: { op: string; point?: { x: number; y: number } }[];
    steps: { title: string }[] } = JSON.parse(await readFile(join(root, 'timeline.json'), 'utf8'));
  assert.ok(data.frames.length > 0, 'Finalised timeline should contain frames');
  assert.ok(data.frames.every((frame, index) => frame.ms >= (data.frames[index - 1]?.ms ?? 0)));
  for (const frame of data.frames) {
    const bytes = await readFile(join(root, frame.file));
    assert.equal(bytes.subarray(0, 2).toString('hex'), 'ffd8', 'Stored frames should be JPEGs');
  }
  return data;
}

export async function changeFrame(tab: G4Page) {
  const before = (await tab.record.status()).frames;
  await tab.page.evaluate(`document.body.style.background = document.body.style.background === 'aliceblue' ? 'seashell' : 'aliceblue'`);
  return waitFor(() => tab.record.status(), ({ frames }) => frames > before, 'Capture the changed page');
}
