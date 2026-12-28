import assert from 'node:assert/strict';
import type { InputStep, SpaceSummary } from '../../shared/protocol.ts';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import type { withHarness } from './harness.ts';

type Harness = Parameters<Parameters<typeof withHarness>[1]>[0];
type PersonTab = Awaited<ReturnType<Harness['person']['connectTab']>>;
type Broker = Awaited<ReturnType<Harness['connectBroker']>>;

const inputArgs: Record<string, Record<string, unknown>> = {
  click: { button: 'left', clickCount: 1 },
  press: { repeat: 1 },
  select: { force: false },
};

export function brokerResult<T>(reply: Awaited<ReturnType<Broker['request']>>): T {
  if (!reply.ok) throw new Error(`${reply.error.code}: ${reply.error.message}`);
  return reply.result as T;
}

export function brokerError(reply: Awaited<ReturnType<Broker['request']>>, code: string) {
  if (reply.ok) assert.fail(`Expected ${code}, received ${JSON.stringify(reply.result)}`);
  expectToolError(`${reply.error.code}: ${reply.error.message}`, code);
  return reply.error;
}

export async function openBrokerPage(harness: Harness, name: string, url: string) {
  const broker = await harness.connectBroker();
  const { tabs: [{ tabId }] } = brokerResult<SpaceSummary>(await broker.request('spaces.create', { name, url }));
  const page = await harness.person.connectTab(tabId);
  await waitFor(() => page.evaluate('location.href'), (value) => value === url, 'The fixture should commit');
  await waitFor(() => page.evaluate('document.readyState'), (value) => value === 'complete', 'The fixture should load');
  return {
    broker, tabId, page,
    batch: (steps: InputStep[], deadlineMs = 8_000, waitMs?: number) => broker.request('input.batch', { tabId, steps, deadlineMs }, waitMs),
  };
}

export async function openPage(harness: Harness, name: string, url: string, waitUntil: 'load' | 'commit' = 'load') {
  const space = await createSpace(harness, 0, name, url);
  const { tabId, windowId } = space;
  const page = await harness.person.connectTab(tabId);
  const reply = (tool: string, args: Record<string, unknown> = {}) =>
    harness.callToolReply(0, `browser_${tool}`, { tabId, ...inputArgs[tool], ...args });
  const call = (tool: string, args: Record<string, unknown> = {}) =>
    harness.callTool(0, `browser_${tool}`, { tabId, ...inputArgs[tool], ...args });
  await waitFor(() => page.evaluate('location.href'), (value) => value === url, 'The fixture should commit');
  if (waitUntil === 'load') {
    await waitFor(() => page.evaluate('document.readyState'), (value) => value === 'complete', 'The fixture should load');
  }
  return {
    ...space, page, call, reply,
    action: async <T extends object>(tool: string, args: Record<string, unknown> = {}) =>
      toolResult<T>(await call(tool, args)),
    readSpace: async () => {
      const { spaces } = toolResult<{ spaces: SpaceSummary[] }>(await harness.callTool(0, 'spaces_list'));
      return spaces.find((item) => item.windowId === windowId);
    },
  };
}

export type ToolReply = Awaited<ReturnType<Harness['callToolReply']>>;

export const savedReplyNotice = /^Reply truncated: (\d+) characters omitted\. Full result saved to (".*")\.$/;

export function content(reply: ToolReply) {
  assert.ok(Array.isArray(reply.content), 'The tool should return MCP content blocks');
  if (reply.isError) {
    const error = reply.content.find((part) => part.type === 'text');
    throw new Error(error?.text ?? 'The tool error had no text');
  }
  return reply.content;
}

export function textBlock(reply: ToolReply, index = 0): string {
  const block = content(reply)[index];
  assert.ok(block?.type === 'text');
  const text: string = block.text;
  return text.startsWith('"') ? JSON.parse(text) : text;
}

export function imageBlock(reply: ToolReply) {
  const item = content(reply).find((part) => part.type === 'image');
  assert.ok(item, 'The tool should return an inline image');
  return { mimeType: item.mimeType as string, bytes: Buffer.from(item.data, 'base64') };
}

export function screenshotMeta(reply: ToolReply) {
  const item = content(reply).find((part) => part.type === 'text');
  assert.ok(item, 'The screenshot should return metadata');
  return toolResult<{
    mimeType: string; scale: number; bytes: number; savedTo?: string;
    viewport: { width: number; height: number };
    contentSize: { width: number; height: number };
    clip?: { width: number; height: number }; fullPage: boolean;
  }>(JSON.parse(item.text));
}

export function pngSize(png: Buffer) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** Reads on the extension's page: Brave changes the colours a web page reads from a canvas. */
export function imagePixels(harness: Harness, bytes: Buffer, mimeType: string, points: readonly [number, number][]) {
  const image = JSON.stringify(`data:${mimeType};base64,${bytes.toString('base64')}`);
  return harness.person.extension.evaluate<number[][]>(`(async () => {
    const img = new Image();
    img.src = ${image};
    await img.decode();
    const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0);
    return ${JSON.stringify(points)}.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
  })()`);
}

export function center(page: PersonTab, selector: string) {
  return page.evaluate<{ x: number; y: number }>(`(() => {
    const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    if (!box.width || !box.height) throw new Error('Fixture target has no visible box');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
}

export function snapshotRef(snapshot: string, role: string, name: string) {
  const line = snapshot.split('\n').find((item) => item.trimStart().startsWith(`- ${role} "${name}" @`));
  const ref = line?.match(/@\d+/)?.[0];
  assert.ok(ref, `Expected a ref for ${role} "${name}" in:\n${snapshot}`);
  return ref;
}

export function keyStep(type: 'keyDown' | 'keyUp', key: string, delayMs?: number): InputStep {
  const capital = key.toUpperCase();
  return {
    method: 'Input.dispatchKeyEvent',
    params: { type, key, code: `Key${capital}`, windowsVirtualKeyCode: capital.charCodeAt(0), ...(type === 'keyDown' && { text: key }) },
    delayMs,
  };
}
