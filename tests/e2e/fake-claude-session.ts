/**
 * Plays an interactive `claude` for tests/e2e/claude-session.test.ts, so that no test pays for a model. It takes the
 * command line of the real one, keeps its settings where the real one does, and works in the demo shop through the MCP
 * server that the command line names. Each line of its input is a task; it prints what it does.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

// An unknown option ends the real command, and this one.
const { values: options } = parseArgs({
  options: {
    'mcp-config': { type: 'string' }, 'strict-mcp-config': { type: 'boolean' }, 'no-chrome': { type: 'boolean' },
    allowedTools: { type: 'string' },
  },
});

// The real one saves state at every start: in ~/.claude and ~/.claude.json, or in the folder of CLAUDE_CONFIG_DIR.
const home = process.env.HOME!;
const settings = process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude');
mkdirSync(settings, { recursive: true });
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? home, '.claude.json'), JSON.stringify({ projects: { [process.cwd()]: {} } }));
writeFileSync(join(settings, '.credentials.json'), '{}');
appendFileSync(join(settings, 'settings.json'), '\n');
// It takes the servers of the folder and of the Person too, unless it is told not to.
if (!options['strict-mcp-config']) throw new Error('Other MCP servers would be loaded');

const { mcpServers } = JSON.parse(readFileSync(options['mcp-config']!, 'utf8'));
const [[serverName, server]] = Object.entries<{ command: string; args: string[]; env: Record<string, string> }>(mcpServers);
if (options.allowedTools !== `mcp__${serverName}__*`) throw new Error('Each tool would need a permission');
const client = new Client({ name: 'claude-code', version: '0.0.0' });
await client.connect(new StdioClientTransport({ ...server, stderr: 'inherit' }));
console.log(`connected ${JSON.stringify(server.args)}`);

async function call(name: string, input: Record<string, unknown>) {
  const { content, isError } = await client.callTool({ name, arguments: input }) as {
    content: { text: string }[]; isError?: boolean;
  };
  if (isError) throw new Error(content[0].text);
  return JSON.parse(content[0].text);
}

let space: { spaceId: number; tabId: number };
const click = (target: string, more: object = {}) =>
  call('browser_click', { tabId: space.tabId, target, button: 'left', clickCount: 1, ...more });
const open = (path: string) => call('browser_navigate', { tabId: space.tabId, url: new URL(path, shop).href });
let shop = '';

for await (const task of createInterface({ input: process.stdin })) {
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(task)?.[0];
  if (url) {
    shop = url;
    space = await call('spaces_create', { name: 'Shop', url });
    await click('text=Fernway Kettle');
    await click('text="Add to cart"', { waitForText: 'Added to cart.' });
  } else {
    // It goes on until the Person takes over, and finishes when it has control again.
    let error: unknown;
    while (!error) {
      await open('/product/mugs').catch((reason: unknown) => { error = reason; });
      if (error) break;
      console.log('working');
      // The model thinks here. A page that navigates all the time takes the Dock away under the Person's click.
      await delay(3_000);
    }
    console.log(`stopped ${String(error)}`);
    await call('space_wait_for_control', { spaceId: space!.spaceId, timeoutMs: 30_000 });
    await open('/product/mugs');
    await click('text="Add to cart"', { waitForText: 'Added to cart.' });
  }
  console.log('finished');
}
