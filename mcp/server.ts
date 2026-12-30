import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolRequest, CallToolResult, JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { homedir } from 'node:os';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import { MCP_SERVER_NAME, cleanAgentName, resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure, protocolError } from '../shared/protocol-error.ts';
import type { GiveBackNoteScope, ProtocolError } from '../shared/protocol.ts';
import { BrokerClient } from './broker-client.ts';
import { Blocks, json } from './blocks.ts';
import { createCallLog } from './call-log.ts';
import type { BrowserDriver } from './browser-driver.ts';
import { ChromeDriver } from './chrome/driver.ts';
import { FirefoxDriver, firefoxSelected } from './firefox/driver.ts';
import { GiveBackNoteReplies } from './give-back-note.ts';
import { lookForMore, takeLate } from './page-watch.ts';
import { registerPhaseOne } from './phase-one-tools.ts';
import { registerAdvanced } from './advanced-tools.ts';
import { registerPhaseTwo } from './phase-two-tools.ts';
import { browserRecord, createRecordingTools } from './record-tool.ts';
import { browserReport, createReportTool } from './report-tool.ts';
import { cleanOldReplies, limitReply } from './reply-limit.ts';
import { browserRun, createRunHandler } from './run-tool.ts';
import { agentInstructions, tools } from './tool-schemas.ts';

const home = resolveStateFolder(homedir(), process.env);
const useFirefox = firefoxSelected(home);
const broker = new BrokerClient({ home, browser: useFirefox ? 'firefox' : undefined });
const logCall = createCallLog(broker.home, cleanAgentName(broker.agentName));
const server = new Server(
  { name: MCP_SERVER_NAME, version: pkg.version },
  { instructions: agentInstructions, capabilities: { tools: { listChanged: true } } },
);
server.onclose = () => broker.close();

const definitions = new Map<string, (typeof tools)[number]>(tools.map((tool) => [tool.name, tool]));
type SetNoteScope = (scope: GiveBackNoteScope) => void;
const handlers = new Map<string, (input: unknown, setNoteScope?: SetNoteScope) => Promise<unknown>>();

function handle<Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema },
  run: (args: z.output<Schema>, setNoteScope?: SetNoteScope) => Promise<unknown>,
) {
  handlers.set(tool.name, async (input, setNoteScope) => {
    const args = parseInput(tool.inputSchema, input);
    const observe = reports.observeAction(tool.name, args);
    const { tabId } = args as { tabId?: number };
    const execute = () => run(args, setNoteScope);
    const result = await (tabId === undefined ? execute() : engine.onPage(tool.name, tabId, execute));
    observe?.(result);
    return result;
  });
}

function parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ProtocolFailure({ code: 'BAD_REQUEST', message: parsed.error.issues[0].message });
  }
  return parsed.data;
}

const firefox = useFirefox ? new FirefoxDriver(broker, { freezeReport: () => reports.freezeReport() }) : undefined;
const recordings: ReturnType<typeof createRecordingTools> | undefined =
  firefox ? undefined : createRecordingTools(broker, (tabId) => reports.recordingTimeline(tabId) ?? []);
const chrome = recordings && new ChromeDriver(broker, {
  freezeReport: () => reports.freezeReport(),
  cancelPendingRecordingStart: recordings.cancelPendingRecordingStart,
  finalizeRecording: recordings.finalizeRecording,
}, recordings);
const engine: BrowserDriver = firefox ?? chrome!;
const reports: ReturnType<typeof createReportTool> = createReportTool((firefox ?? chrome)!, recordings?.syncReport, !firefox);
registerPhaseOne(handle, broker, engine);
registerPhaseTwo(handle, broker, engine);
if (chrome && recordings) {
  broker.on('event', (event) => {
    if (event.type === 'panel' && event.action === 'stop-recording') {
      void recordings.stopRecordingFromPanel(event.tabId).catch((error) => console.warn('Panel recording export failed', error));
    }
  });
  registerAdvanced(handle, chrome);
  handle(browserRecord, recordings.handle);
}
handle(browserReport, reports.handle);
handle(browserRun, createRunHandler(engine, broker, async (name, args) => handlers.get(name)!(args), { onStep: reports.stepFromScript }));

function toolError({ code, message }: ProtocolError): { reply: CallToolResult; code: string } {
  return { reply: { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] }, code };
}

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({
    name, description, inputSchema: { ...z.toJSONSchema(inputSchema, { io: 'input', target: 'draft-7' }), type: 'object' },
  })),
}));

/** They return an action receipt. */
const actionTools = new Set(['browser_click', 'browser_type', 'browser_press', 'browser_select', 'browser_drag']);
const looksItself = (name: string) => actionTools.has(name) || name === 'browser_navigate';

const noteReplies = new GiveBackNoteReplies(broker.home,
  (scope, signal) => broker.request('space.giveBackNote', scope, 1_000, signal),
  (spaceId, throughNoteId, signal) =>
    broker.request('space.authorizeGiveBackNotes', { spaceId, throughNoteId }, 1_000, signal),
  (spaceId, deliveryId, delivered) =>
    broker.request('space.readGiveBackNote', { spaceId, deliveryId, delivered }, 1_000),
  (target) => engine.pointerRef(target));
const noteScopes = new Map<RequestId, {
  scope: GiveBackNoteScope;
  limit?: number;
  signal: AbortSignal;
  discard: () => void;
}>();

class ReplyTransport extends StdioServerTransport {
  override async send(message: JSONRPCMessage) {
    const pending = 'id' in message && message.id !== undefined ? noteScopes.get(message.id) : undefined;
    if (!pending) return super.send(message);
    pending.discard();
    pending.signal.removeEventListener('abort', pending.discard);
    if (!('result' in message)) return super.send(message);
    await noteReplies.send(pending.scope, message.result as CallToolResult, pending.limit, pending.signal,
      // A write can be buffered. Acknowledge the Give-back note only after stdout reports completion.
      (result) => new Promise<void>((resolve, reject) => {
        process.stdout.write(serializeMessage({ ...message, result }), (error) => {
          if (error) reject(error);
          else resolve();
        });
      }));
  }
}

function noteScope({ name, arguments: args }: CallToolRequest['params']): GiveBackNoteScope | undefined {
  const shape = definitions.get(name)?.inputSchema.shape;
  if (!shape || !args) return;
  if (name === 'browser_tabs') {
    if (args.action === 'list' || args.action === 'new') {
      return typeof args.spaceId === 'number' ? { spaceId: args.spaceId } : undefined;
    }
  }
  if ('tabId' in shape && typeof args.tabId === 'number') return { tabId: args.tabId };
  if ('spaceId' in shape && typeof args.spaceId === 'number') return { spaceId: args.spaceId };
}

async function callTool(params: CallToolRequest['params'], setNoteScope: SetNoteScope) {
  const definition = definitions.get(params.name);
  if (!definition) return toolError({ code: 'BAD_REQUEST', message: `Tool ${params.name} not found.` });

  const tabId = params.arguments?.tabId;
  const state = typeof tabId === 'number' ? engine.knownTab(tabId) : undefined;
  // An action looks for itself, right before its input.
  const looked = state && !looksItself(params.name) ? lookForMore(engine, state).catch(() => undefined) : undefined;
  const result = await runTool(definition, params, setNoteScope);
  // A paused or busy page must not hold back the result; the next one looks again.
  if (looked && state?.lastReceipt) await Promise.race([looked, new Promise((resolve) => { setTimeout(resolve, 250).unref(); })]);
  for (const text of state ? await takeLate(engine, state) : []) result.reply.content.push({ type: 'text', text });
  return result;
}

async function runTool(definition: (typeof tools)[number], params: CallToolRequest['params'],
  setNoteScope: SetNoteScope): Promise<{ reply: CallToolResult; code?: string }> {
  try {
    const input = params.arguments ?? {};
    firefox?.refuse(params.name);
    if (firefox) await firefox.prepare(params.name, parseInput(definition.inputSchema, input) as Parameters<FirefoxDriver['prepare']>[1]);
    const run = handlers.get(params.name);
    if (!run) {
      parseInput(definition.inputSchema, input);
      return toolError({ code: 'INTERNAL', message: 'Not implemented in this build.' });
    }
    const result = await run(input, setNoteScope);
    const notice = broker.updateNotice();
    const extra: CallToolResult['content'] = notice ? [{ type: 'text', text: notice }] : [];
    if (result instanceof Blocks) {
      return { reply: { content: [...result.blocks, ...extra], ...(result.isError ? { isError: true } : {}) }, code: result.code };
    }
    return { reply: { content: [json(result), ...extra] } };
  } catch (error) {
    if (!(error instanceof ProtocolFailure)) console.error(error);
    return toolError(protocolError(error));
  }
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId, signal }) => {
  const started = performance.now();
  let resolvedScope: GiveBackNoteScope | undefined;
  const { reply, code } = await callTool(params, (scope) => { resolvedScope = scope; });
  const shape = definitions.get(params.name)?.inputSchema.shape;
  const limit = shape && 'maxChars' in shape ? shape.maxChars.safeParse(params.arguments?.maxChars).data : undefined;
  const scope = !code && !reply.isError && (resolvedScope ?? noteScope(params));
  if (scope && !signal.aborted) {
    const discard = () => { noteScopes.delete(requestId); };
    signal.addEventListener('abort', discard, { once: true });
    noteScopes.set(requestId, { scope, limit, signal, discard });
  }
  const limited = scope ? reply : await limitReply(reply, broker.home, limit);
  // An unknown name is free text from the Agent, so it stays out of the log.
  logCall(definitions.has(params.name) ? params.name : 'unknown', performance.now() - started, code);
  return limited;
});

await cleanOldReplies(broker.home);
await server.connect(new ReplyTransport());
