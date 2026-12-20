import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import pkg from '../package.json' with { type: 'json' };
import { MCP_SERVER_NAME } from '../shared/identity.ts';
import { agentInstructions, tools } from './tool-schemas.ts';

const server = new McpServer(
  { name: MCP_SERVER_NAME, version: pkg.version },
  { instructions: agentInstructions },
);

for (const { name, description, inputSchema } of tools) {
  server.registerTool(name, { description, inputSchema }, (): CallToolResult => ({
    isError: true,
    content: [{ type: 'text', text: 'INTERNAL: Not implemented in this build.' }],
  }));
}

await server.connect(new StdioServerTransport());
