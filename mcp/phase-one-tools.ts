import type { z } from 'zod';
import { maskCredentials } from '../shared/credential-mask.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../shared/local-url.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { AgentEvent, GiveBackNoteScope, JsonObject, Operation, OperationArgs, SpaceSummary } from '../shared/protocol.ts';
import type { BrokerClient } from './broker-client.ts';
import { readEvaluationFile } from './evaluation-file.ts';
import { tools } from './tool-schemas.ts';

type Register = <Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema },
  run: (args: z.output<Schema>, setNoteScope?: (scope: GiveBackNoteScope) => void) => Promise<unknown>,
) => void;

function definition<Name extends (typeof tools)[number]['name']>(name: Name) {
  return tools.find((tool): tool is Extract<(typeof tools)[number], { name: Name }> => tool.name === name)!;
}

function badRequest(message: string): never {
  throw new ProtocolFailure({ code: 'BAD_REQUEST', message });
}

function rejectLocal(url: unknown) {
  if (isLocalUrl(url)) badRequest(LOCAL_URL_MESSAGE);
}

async function waitForControl(broker: BrokerClient, spaceId: number, timeoutMs: number) {
  let latest: SpaceSummary | undefined;
  let finish: (() => void) | undefined;
  let error: ProtocolFailure | undefined;
  const onEvent = (event: AgentEvent) => {
    if (event.type === 'control' && event.space.spaceId === spaceId) {
      latest = event.space;
    } else if (event.type === 'space-closed' && event.spaceId === spaceId) {
      error = new ProtocolFailure({ code: 'SPACE_CLOSED', message: event.reason ?? 'The Person closed the Space.' });
    } else if (event.type === 'extension' && !event.connected) {
      error = new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message: 'The extension is not connected.' });
    } else return;
    finish?.();
  };
  broker.on('event', onEvent);
  const deadline = performance.now() + timeoutMs;
  try {
    const initial = await broker.request<SpaceSummary>('spaces.list', { spaceId });
    let space = latest ?? initial;
    for (;;) {
      if (error) throw error;
      if (space.owner !== initial.owner) {
        throw new ProtocolFailure({ code: 'NOT_OWNER', message: 'This agent does not own the space. Use space_claim first.' });
      }
      if (space.control === 'AGENT_CONTROL') return { inControl: true, space };
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { inControl: false, space };
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { finish = undefined; resolve(); }, remaining);
        finish = () => { clearTimeout(timer); finish = undefined; resolve(); };
      });
      space = latest ?? initial;
    }
  } finally {
    broker.off('event', onEvent);
  }
}

export function registerPhaseOne(handle: Register, broker: BrokerClient, onTab: (tabId: number) => Promise<void> | void = () => undefined,
  onOwnTab: (tabId: number) => void = () => undefined) {
  const request = <Op extends Operation>(op: Op) => (args: OperationArgs[Op]) => broker.request(op, args);

  handle(definition('spaces_create'), async (args) => {
    rejectLocal(args.url);
    const space = await broker.request<SpaceSummary>('spaces.create', args);
    await onTab(space.tabs[0].tabId);
    return { ...space, tabId: space.tabs[0].tabId };
  });
  handle(definition('spaces_list'), async () => {
    const list = await broker.request<{ you: string; name: string; spaces: SpaceSummary[] }>('spaces.list', {});
    return { ...list, browser: broker.browser };
  });
  handle(definition('spaces_close'), request('spaces.close'));
  handle(definition('spaces_switch'), request('spaces.switch'));
  handle(definition('spaces_rename'), request('spaces.rename'));
  handle(definition('space_claim'), request('space.claim'));
  handle(definition('space_release'), request('space.release'));
  handle(definition('space_handoff'), request('space.handoff'));
  handle(definition('space_resume'), request('space.resume'));
  handle(definition('space_wait_for_control'), ({ spaceId, timeoutMs }) => waitForControl(broker, spaceId, timeoutMs));
  handle(definition('space_status'), request('space.setStatus'));
  handle(definition('space_mark_error'), request('space.markError'));

  handle(definition('browser_tabs'), async ({ action, spaceId, tabId, url }, setNoteScope) => {
    if (action === 'list' || action === 'new') {
      if (spaceId === undefined) badRequest(`spaceId is required for action ${action}.`);
      if (action === 'list') return broker.request('tabs.list', { spaceId });
      rejectLocal(url);
      const tab = await broker.request<{ tabId: number }>('tabs.create', { spaceId, url });
      onOwnTab(tab.tabId);
      return tab;
    }
    if (tabId === undefined) badRequest(`tabId is required for action ${action}.`);
    if (action === 'close') {
      const { spaceId, ...result } = await broker.request<{ closed: boolean; spaceId: number }>('tabs.close', { tabId });
      if (spaceId !== undefined) setNoteScope?.({ spaceId });
      return result;
    }
    const operation = { select: 'tabs.activate', adopt: 'tabs.adopt' } as const;
    return broker.request(operation[action], { tabId });
  });

  handle(definition('browser_navigate'), async ({ snapshot, snapshotScope: _snapshotScope, ...args }) => {
    if ((args.url !== undefined) === (args.reload === true)) badRequest('Pass exactly one of url or reload.');
    rejectLocal(args.url);
    if (snapshot) throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'Navigation snapshots are unavailable in this build.' });
    return broker.request('tabs.navigate', args, Math.max(60_000, args.timeoutMs + 5_000));
  });

  handle(definition('browser_evaluate'), async ({ tabId, expression, file, frameId, awaitPromise, timeoutMs }) => {
    if ((expression === undefined) === (file === undefined)) badRequest('Pass exactly one of expression or file.');
    if (timeoutMs !== undefined && timeoutMs < 1) badRequest('timeoutMs must be positive.');
    const code = file === undefined ? expression! : await readEvaluationFile(file);
    const result = await broker.request<{
      result?: { value?: unknown; unserializableValue?: string };
      exceptionDetails?: unknown;
    }>('cdp', {
      tabId, method: 'Runtime.evaluate', frameId, deadlineMs: timeoutMs, evaluate: true,
      params: {
        expression: code, awaitPromise,
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      },
    }, Math.max(60_000, (timeoutMs ?? 45_000) + 5_000));
    return result.exceptionDetails === undefined
      ? result.result?.value ?? result.result?.unserializableValue ?? null
      : { exceptionDetails: result.exceptionDetails };
  });

  handle(definition('browser_cdp'), async ({ tabId, method, params, sessionId }) => {
    if (method === 'Page.navigate') rejectLocal(params.url);
    return maskCredentials(await broker.request('cdp', { tabId, sessionId, method, params: params as JsonObject }));
  });
  handle(definition('browser_capabilities'), request('capabilities'));
}
