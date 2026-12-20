import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import { MCP_SERVER_NAME } from '../shared/identity.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../shared/local-url.ts';
import { ProtocolFailure, protocolError } from '../shared/protocol-error.ts';
import type { ProtocolError, SpaceSummary } from '../shared/protocol.ts';
import { BrokerClient } from './broker-client.ts';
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

handle(tools.find((tool) => tool.name === 'spaces_create')!, async (args) => {
  if (isLocalUrl(args.url)) throw new ProtocolFailure({ code: 'BAD_REQUEST', message: LOCAL_URL_MESSAGE });
  const space = await broker.request<SpaceSummary>('spaces.create', args);
  return { ...space, tabId: space.tabs[0].tabId };
});

handle(tools.find((tool) => tool.name === 'spaces_list')!, async (args) => {
  const list = await broker.request<{ you: string; name: string; spaces: SpaceSummary[] }>('spaces.list', args);
  return { ...list, browser: broker.browser };
});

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
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
  } catch (error) {
    return toolError(protocolError(error));
  }
});

await server.connect(new StdioServerTransport());
