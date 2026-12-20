import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import { MCP_SERVER_NAME } from '../shared/identity.ts';
import { ProtocolFailure, protocolError } from '../shared/protocol-error.ts';
import type { ProtocolError } from '../shared/protocol.ts';
import { BrokerClient } from './broker-client.ts';
import { Blocks } from './blocks.ts';
import { Engine } from './engine.ts';
import { registerPhaseOne } from './phase-one-tools.ts';
import { registerAdvanced } from './advanced-tools.ts';
import { registerPhaseTwo } from './phase-two-tools.ts';
import { agentInstructions, tools } from './tool-schemas.ts';

const broker = new BrokerClient();
const server = new Server(
  { name: MCP_SERVER_NAME, version: pkg.version },
  { instructions: agentInstructions, capabilities: { tools: { listChanged: true } } },
);
server.onclose = () => broker.close();

const definitions = new Map<string, (typeof tools)[number]>(tools.map((tool) => [tool.name, tool]));
const handlers = new Map<string, (input: unknown) => Promise<unknown>>();

function handle<Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema },
  run: (args: z.output<Schema>) => Promise<unknown>,
) {
  handlers.set(tool.name, async (input) => run(parseInput(tool.inputSchema, input)));
}

function parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ProtocolFailure({ code: 'BAD_REQUEST', message: parsed.error.issues[0].message });
  }
  return parsed.data;
}

const engine = new Engine(broker);
// Watching a tab from its first moment lets the engine see requests that start before the first tool call.
registerPhaseOne(handle, broker, async (tabId) => { await engine.ensureTab(tabId).catch(() => undefined); });
registerPhaseTwo(handle, broker, engine);
registerAdvanced(handle, engine);

function toolError({ code, message }: ProtocolError): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
}

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({
    name, description, inputSchema: { ...z.toJSONSchema(inputSchema, { io: 'input', target: 'draft-7' }), type: 'object' },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }): Promise<CallToolResult> => {
  const definition = definitions.get(params.name);
  if (!definition) return toolError({ code: 'BAD_REQUEST', message: `Tool ${params.name} not found.` });

  try {
    const input = params.arguments ?? {};
    const run = handlers.get(params.name);
    if (!run) {
      parseInput(definition.inputSchema, input);
      return toolError({ code: 'INTERNAL', message: 'Not implemented in this build.' });
    }
    const result = await run(input);
    if (result instanceof Blocks) return { content: result.blocks };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
  } catch (error) {
    if (!(error instanceof ProtocolFailure)) console.error(error);
    return toolError(protocolError(error));
  }
});

await server.connect(new StdioServerTransport());
