import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { gate } from '../shared/control.ts';
import type { SpaceSummary } from '../shared/protocol.ts';
import { Blocks, json, text } from './blocks.ts';
import type { BrokerClient } from './broker-client.ts';
import { fail } from './browser-driver.ts';
import type { BrowserDriver } from './browser-driver.ts';
import { isRunStop, runScript } from './run-sandbox.ts';
import { DEFAULT_SNAPSHOT_MAX_LINES } from './snapshot.ts';
import { tools } from './tool-schemas.ts';

export const browserRun = tools.find((tool) => tool.name === 'browser_run')!;
type RunInput = z.output<typeof browserRun.inputSchema>;
type Invoke = (name: string, args: unknown) => Promise<unknown>;

export interface RunToolOptions {
  onStep?: (tabId: number, step: { title: string; how?: string; expect?: string }) => unknown;
}

const step = z.object({ title: z.string().min(1).max(200), how: z.string().optional(), expect: z.string().optional() });

function options(value: unknown) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) fail('BAD_REQUEST', 'Pass an options object.');
  return value;
}

function scriptCall(engine: BrowserDriver, invoke: Invoke, { onStep }: RunToolOptions, tabId: number, op: string, values: unknown[]) {
  const [first, second, third] = values;
  const tool = (name: string, args: object) => invoke(`browser_${name}`, { ...args, tabId });
  switch (op) {
    case 'click': return tool(op, { button: 'left', clickCount: 1, ...options(second), target: first });
    case 'type': return tool(op, { ...options(third), target: first === null ? undefined : first, text: second });
    case 'fill': return tool('type', { target: first, text: second, clear: true });
    case 'select': return tool(op, { target: first, values: second, force: false });
    case 'press': return tool(op, { repeat: 1, ...options(second), keys: first });
    case 'hover': return tool(op, { target: first });
    case 'scroll': {
      const { target, ...scroll } = options(first) as { target?: unknown };
      return tool(op, { ...scroll, target: target === null ? undefined : target });
    }
    case 'drag': return tool(op, { from: first, to: second });
    case 'upload': return tool(op, { target: first, files: second });
    case 'dialog': return tool(op, { accept: first, promptText: second });
    case 'navigate': return tool(op, { ...options(second), url: first, reload: false });
    case 'reload': return tool('navigate', { ...options(first), url: undefined, reload: true });
    case 'wait':
      if (typeof first === 'string') {
        if (!first.trim()) fail('BAD_REQUEST', 'Pass a non-empty wait selector.');
        return tool(op, { selector: first });
      }
      if (typeof first === 'number') return tool(op, { delayMs: first, timeoutMs: Math.min(120_000, first + 1000) });
      return tool(op, options(first));
    case 'snapshot': {
      const input: { root?: unknown } = options(first);
      return tool(op, input.root === undefined ? { maxLines: DEFAULT_SNAPSHOT_MAX_LINES, ...input } : input);
    }
    case 'url': return engine.pageState(tabId).then(({ url }) => url);
    case 'evaluate': {
      if (typeof first !== 'string' || !first.trim()) fail('BAD_REQUEST', 'Pass a JavaScript expression or function.');
      const args = values.slice(1);
      const code = args.length ? `(${first})(...${JSON.stringify(args)})` : first;
      return engine.onPage('browser_evaluate', tabId, () => engine.evaluate(tabId, code, { awaitPromise: true, json: true, agent: true }));
    }
    case 'step': {
      const parsed = step.safeParse({ ...options(second), title: first });
      if (!parsed.success) fail('BAD_REQUEST', parsed.error.issues[0].message);
      return onStep?.(tabId, parsed.data);
    }
    default: fail('BAD_REQUEST', `Unknown script operation ${op}.`);
  }
}

function scriptValue(result: unknown) {
  if (!(result instanceof Blocks)) return result;
  const texts = result.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []);
  if (texts.length < 2) return texts[0];
  return JSON.parse(texts[0]); // Action receipts precede their optional snapshot block.
}

export function createRunHandler(engine: BrowserDriver, broker: BrokerClient, invoke: Invoke, hooks: RunToolOptions = {}) {
  const listSpaces = (timeoutMs?: number) => broker.request<{ you: string; spaces: SpaceSummary[] }>('spaces.list', {}, timeoutMs);

  async function pageSnapshot(tabId: number, spaceId: number, scope: RunInput['snapshotScope']) {
    const { spaces } = await listSpaces(2_000).catch(() => ({ spaces: [] as SpaceSummary[] }));
    const current = spaces.find((space) => space.spaceId === spaceId);
    if (!current?.tabs.some((tab) => tab.tabId === tabId)) return 'Snapshot unavailable. The tab left its Space.';
    if (current?.control === 'AGENT_PAUSED') return 'Snapshot skipped. The next command waits for Resume.';
    if (current?.control !== 'AGENT_CONTROL') return 'Snapshot unavailable. The Agent no longer controls this page.';
    const watch = engine.watchControl(tabId, { spaceId, allowPause: false });
    const controller = new AbortController();
    void watch.failed.catch((error) => controller.abort(error));
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]);
    const snapshotId = randomUUID();
    try {
      return await broker.inRun({ id: snapshotId, signal, spaceId }, async () =>
        scriptValue(await invoke('browser_snapshot', { tabId, scope })) as string);
    } catch (error) {
      if (controller.signal.aborted) {
        const state = await listSpaces(2_000).catch(() => undefined);
        if (state?.spaces.find((space) => space.spaceId === spaceId)?.control === 'AGENT_PAUSED') {
          return 'Snapshot skipped. The next command waits for Resume.';
        }
      }
      return `Snapshot unavailable. ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      watch.dispose();
      void broker.cancelRun(snapshotId);
    }
  }

  return async ({ tabId, file, script, args, timeoutMs, maxSteps, snapshot, snapshotScope }: RunInput) => {
    if ((file === undefined) === (script === undefined)) fail('BAD_REQUEST', 'Pass exactly one of file or script.');
    const { you, spaces } = await listSpaces();
    const space = spaces.find((item) => item.tabs.some((tab) => tab.tabId === tabId));
    if (!space) fail('TAB_NOT_IN_SPACE', `Tab ${tabId} is not in a Space.`);
    const decision = gate(space, you);
    if (decision.kind === 'reject') fail(decision.code, decision.message);
    if (!space.tabs.find((tab) => tab.tabId === tabId)?.managed) fail('TAB_NOT_MANAGED', 'Adopt this tab before running a script.');

    const watch = engine.watchControl(tabId, { spaceId: space.spaceId, allowPause: true });
    const controller = new AbortController();
    void watch.failed.catch((error) => controller.abort(error));
    const runId = randomUUID();
    let cancelled: Promise<unknown> | undefined;
    try {
      const source = file === undefined ? { code: script! } : { file };
      const result = await runScript({
        ...source, args, timeoutMs, maxSteps, signal: controller.signal,
        onEnd: () => { cancelled = broker.cancelRun(runId); },
        call: (op, values, _line, signal) => broker.inRun({ id: runId, signal, spaceId: space.spaceId }, async () =>
          scriptValue(await scriptCall(engine, invoke, hooks, tabId, op, values))),
      });
      await cancelled;
      if (result.ok && !snapshot) return result;
      const page = result.error?.code === 'EXTENSION_NOT_CONNECTED'
        ? 'Snapshot unavailable. The browser connection was lost.'
        : await pageSnapshot(tabId, space.spaceId, snapshotScope);
      if (result.error && isRunStop(result.error.code)) {
        const { code, message } = result.error;
        return new Blocks([text(`${code}: ${message}`), text(page)], true, code);
      }
      return new Blocks([json(result), text(page)], false, result.error?.code);
    } finally {
      watch.dispose();
    }
  };
}
