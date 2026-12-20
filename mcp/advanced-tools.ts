import { chmod, mkdir, open as openFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import type { z } from 'zod';
import { resolveStateFolder } from '../shared/identity.ts';
import type { JsonObject } from '../shared/protocol.ts';
import { fail } from './engine.ts';
import type { Engine } from './engine.ts';
import { checkHostPath } from './evaluation-file.ts';
import { tools } from './tool-schemas.ts';

type Register = <Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema }, run: (args: z.output<Schema>) => Promise<unknown>,
) => void;

function definition<Name extends (typeof tools)[number]['name']>(name: Name) {
  return tools.find((tool): tool is Extract<(typeof tools)[number], { name: Name }> => tool.name === name)!;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const DEFAULT_CATEGORIES = 'devtools.timeline,v8.execute,blink.user_timing,loading';

async function writePrivate(path: string, data: string | Buffer, overwrite: boolean) {
  await mkdir(dirname(path), { recursive: true });
  const handle = await openFile(path, overwrite ? 'w' : 'wx', 0o600);
  try { await handle.chmod(0o600); await handle.writeFile(data); } finally { await handle.close(); }
}

export function registerAdvanced(handle: Register, engine: Engine) {
  const tracing = new Set<number>();

  handle(definition('browser_trace'), async ({ tabId, action, categories, path, overwrite }) => {
    const state = await engine.ensureTab(tabId);
    if (action === 'start') {
      if (tracing.has(tabId)) fail('BAD_REQUEST', 'A trace is already running on this tab. Stop it first.');
      await engine.cdp(tabId, 'Performance.enable').catch(() => undefined);
      await engine.cdp(tabId, 'Tracing.start', { categories: categories ?? DEFAULT_CATEGORIES, transferMode: 'ReturnAsStream' });
      tracing.add(tabId);
      return { tracing: true, categories: categories ?? DEFAULT_CATEGORIES };
    }
    if (!tracing.has(tabId)) fail('BAD_REQUEST', 'No trace is running on this tab.');
    const captures = join(resolveStateFolder(homedir(), process.env), 'captures');
    const stamp = `${Date.now()}`;
    let target = join(captures, `trace-${stamp}.json`);
    if (path !== undefined) {
      if (!isAbsolute(path)) fail('BAD_REQUEST', 'Pass an absolute path.');
      target = resolvePath(path);
      await checkHostPath(target, 'write');
      // An existing file is refused before the trace ends, so the trace keeps running for a retry.
      if (!overwrite && await stat(target).then(() => true, () => false)) {
        fail('BAD_REQUEST', `${target} already exists. Pass overwrite: true or another path; the trace is still running.`);
      }
    }
    const metrics = await engine.cdp<{ metrics: { name: string; value: number }[] }>(tabId, 'Performance.getMetrics').catch(() => ({ metrics: [] }));
    const complete = engine.waitForEvent(tabId, 'Tracing.tracingComplete', 30_000);
    void complete.catch(() => undefined);
    await engine.cdp(tabId, 'Tracing.end');
    tracing.delete(tabId);
    const { stream } = await complete as { stream?: string };
    let json = '';
    if (stream) {
      for (;;) {
        const chunk = await engine.cdp<{ data: string; eof?: boolean }>(tabId, 'IO.read', { handle: stream, size: 1_048_576 });
        json += chunk.data;
        if (chunk.eof) break;
      }
      await engine.cdp(tabId, 'IO.close', { handle: stream }).catch(() => undefined);
    }
    let events: { cat?: string; name?: string; dur?: number }[] = [];
    try { events = (JSON.parse(json) as { traceEvents?: typeof events }).traceEvents ?? (JSON.parse(json) as typeof events); } catch { /* an unreadable trace is still saved */ }
    const byName = new Map<string, number>();
    for (const event of events) if (event.dur && event.name) byName.set(event.name, (byName.get(event.name) ?? 0) + event.dur);
    const summary = {
      events: events.length,
      longest: [...byName].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, micros]) => ({ name, ms: Math.round(micros / 100) / 10 })),
      metrics: Object.fromEntries(metrics.metrics.map(({ name, value }) => [name, value])),
    };
    let savedTo = target;
    let warning: string | undefined;
    try {
      await writePrivate(target, json, overwrite ?? false);
    } catch {
      savedTo = join(captures, `trace-${stamp}.json`);
      warning = `Could not save to ${target}; the trace was saved in the captures folder instead.`;
      await mkdir(captures, { recursive: true, mode: 0o700 });
      await writePrivate(savedTo, json, true);
    }
    await chmod(savedTo, 0o600).catch(() => undefined);
    void state;
    return { savedTo, bytes: Buffer.byteLength(json), summary: summary as unknown as JsonObject, ...(warning ? { warning } : {}) };
  });

  handle(definition('browser_debug'), async (args) => {
    const { tabId, action } = args;
    const state = await engine.ensureTab(tabId);
    const paused = () => state.extra.get('paused') as { callFrames: any[]; reason: string } | undefined;
    const waitPaused = async (ms = 3_000) => {
      const end = performance.now() + ms;
      while (!paused() && performance.now() < end) await sleep(25);
      return paused();
    };
    const resumeLike = async (method: string) => {
      if (!paused()) fail('BAD_REQUEST', 'The debugger is not paused.');
      state.extra.delete('paused');
      await engine.cdp(tabId, method);
      return method === 'Debugger.resume' ? { resumed: true } : { stepped: true, paused: Boolean(await waitPaused(1_500)) };
    };
    switch (action) {
      case 'enable': await engine.cdp(tabId, 'Debugger.enable'); return { enabled: true };
      case 'disable': await engine.cdp(tabId, 'Debugger.disable'); state.extra.delete('paused'); return { enabled: false };
      case 'set_breakpoint': {
        if ((args.url === undefined) === (args.urlRegex === undefined) || args.line === undefined) {
          fail('BAD_REQUEST', 'Pass exactly one of url or urlRegex, and a 1-based line.');
        }
        await engine.cdp(tabId, 'Debugger.enable');
        const result = await engine.cdp<{ breakpointId: string; locations: unknown[] }>(tabId, 'Debugger.setBreakpointByUrl', {
          ...(args.url === undefined ? { urlRegex: args.urlRegex! } : { url: args.url }),
          lineNumber: args.line - 1, ...(args.column === undefined ? {} : { columnNumber: args.column }),
          ...(args.condition === undefined ? {} : { condition: args.condition }),
        });
        return { breakpointId: result.breakpointId, locations: result.locations as unknown as JsonObject[] };
      }
      case 'remove_breakpoint':
        if (!args.breakpointId) fail('BAD_REQUEST', 'Pass breakpointId.');
        await engine.cdp(tabId, 'Debugger.removeBreakpoint', { breakpointId: args.breakpointId });
        return { removed: args.breakpointId };
      case 'pause': {
        await engine.cdp(tabId, 'Debugger.enable');
        await engine.cdp(tabId, 'Debugger.pause');
        void engine.evaluate(tabId, '0').catch(() => undefined);
        return { paused: Boolean(await waitPaused()) };
      }
      case 'resume': return resumeLike('Debugger.resume');
      case 'step_over': return resumeLike('Debugger.stepOver');
      case 'step_into': return resumeLike('Debugger.stepInto');
      case 'step_out': return resumeLike('Debugger.stepOut');
      case 'state': {
        const stop = paused();
        if (!stop) return { paused: false };
        const frames = await Promise.all(stop.callFrames.slice(0, 20).map(async (frame: any, index: number) => {
          const locals: Record<string, unknown> = {};
          for (const scope of (frame.scopeChain as any[]).filter((item) => item.type === 'local' || item.type === 'closure').slice(0, 3)) {
            if (!scope.object?.objectId) continue;
            const props = await engine.cdp<{ result: any[] }>(tabId, 'Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true }).catch(() => ({ result: [] }));
            for (const prop of props.result) locals[prop.name] = prop.value?.value ?? prop.value?.description ?? prop.value?.type;
          }
          return { index, functionName: frame.functionName, url: frame.url, line: frame.location.lineNumber + 1, column: frame.location.columnNumber, locals };
        }));
        return engine.mask({ paused: true, reason: stop.reason, callFrames: frames } as unknown as JsonObject);
      }
      case 'evaluate': {
        const stop = paused();
        if (!stop) fail('BAD_REQUEST', 'The debugger is not paused.');
        if (!args.expression) fail('BAD_REQUEST', 'Pass an expression.');
        const result = await engine.cdp<any>(tabId, 'Debugger.evaluateOnCallFrame', {
          callFrameId: stop.callFrames[0].callFrameId, expression: args.expression, returnByValue: true,
        });
        if (result.exceptionDetails) return { exception: result.exceptionDetails.exception?.description ?? result.exceptionDetails.text };
        return engine.mask({ value: result.result?.value ?? result.result?.description ?? null } as unknown as JsonObject);
      }
    }
  });
}
