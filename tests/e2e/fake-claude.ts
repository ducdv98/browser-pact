/**
 * Plays the `claude` command for tests/e2e/agent-benchmark.test.ts, so that no test pays for a model.
 * It takes the command line of the real one, starts the MCP server that the command line names, does
 * the quiz through it, and prints lines in the `stream-json` format of the real one.
 *
 * Usage: fake-claude.ts SCENARIO REPORT [the arguments of claude]...
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { quizQuestions } from '../../bench/quiz-site.ts';

const [scenario, reportFile, ...args] = process.argv.slice(2);
const text = { type: 'string' } as const;
const on = { type: 'boolean' } as const;
// An unknown option ends the real command, and this one.
const { values: options, positionals: [prompt] } = parseArgs({
  args, allowPositionals: true,
  options: {
    print: { ...on, short: 'p' }, restricted: on, 'strict-mcp-config': on, 'disable-slash-commands': on,
    'no-chrome': on, 'no-session-persistence': on, verbose: on, 'include-partial-messages': on,
    'mcp-config': text, tools: text, allowedTools: text, 'permission-mode': text, model: text,
    'max-budget-usd': text, 'max-turns': text, 'output-format': text,
  },
});

const session_id = randomUUID();
const model = scenario === 'other-model' ? 'claude-haiku-5-5' : options.model!;
let turns = 0;
let cost = 0;

function print(message: object) {
  process.stdout.write(`${JSON.stringify({ ...message, session_id, uuid: randomUUID() })}\n`);
}

/** One answer of the model: the partial messages, then the whole one with only a placeholder for its output. */
function respond(content: object[], outputTokens = 100) {
  turns += 1;
  const id = `msg_${turns}`;
  const usage = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 10_000, output_tokens: 1 };
  const stream = (event: object) => print({ type: 'stream_event', event, parent_tool_use_id: null });
  stream({ type: 'message_start', message: { id, model, usage } });
  print({ type: 'assistant', message: { id, model, role: 'assistant', content, usage }, parent_tool_use_id: null });
  stream({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: outputTokens } });
  stream({ type: 'message_stop' });
  cost += (10 * 2 + 1000 * 2.5 + 10_000 * 0.1 + outputTokens * 10) / 1e6;
}

function finish(result: object, status = 0): never {
  print({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: turns,
    stop_reason: 'end_turn', total_cost_usd: cost, usage: {}, modelUsage: {}, permission_denials: [], ...result,
  });
  process.exit(status);
}

const { mcpServers } = JSON.parse(readFileSync(options['mcp-config']!, 'utf8'));
const [[serverName, server]] = Object.entries<{ command: string; args: string[]; env: Record<string, string> }>(mcpServers);
const transport = new StdioClientTransport({ command: server.command, args: server.args, env: server.env, stderr: 'inherit' });
const client = new Client({ name: 'claude-code', version: '0.0.0' });
await client.connect(transport);
const toolName = (name: string) => `mcp__${serverName}__${name}`;
const { tools } = await client.listTools();

const pids = [process.pid, transport.pid!];
const files = readdirSync('.');
function report() {
  writeFileSync(reportFile, JSON.stringify({ args, prompt, options, pids, mcpServers, env: process.env, files }));
}
report();

print({
  type: 'system', subtype: 'init', cwd: process.cwd(), claude_code_version: '2.1.357', model, permissionMode: 'dontAsk',
  tools: [...tools.map(({ name }) => toolName(name)), ...(scenario === 'extra-tool' ? ['Bash'] : [])],
  mcp_servers: [{ name: serverName, status: 'connected' }], slash_commands: [], skills: [],
  plugins: [{ name: 'cc-plugin-flag', path: 'builtin', source: 'cc-plugin-flag@builtin' }],
  apiKeySource: 'none', output_style: 'default',
});

async function call(name: string, input: Record<string, unknown>) {
  const id = `toolu_${randomUUID()}`;
  respond([{ type: 'tool_use', id, name: toolName(name), input }]);
  const { content, isError } = await client.callTool({ name, arguments: input }) as {
    content: { type: string; text: string }[]; isError?: boolean;
  };
  print({
    type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, parent_tool_use_id: null,
  });
  if (isError) throw new Error(`${name}: ${content[0].text}`);
  return JSON.parse(content[0].text);
}

const url = /http:\/\/127\.0\.0\.1:\d+\/\d+\//.exec(prompt)![0];
const { tabId, spaceId } = await call('spaces_create', { name: 'Quiz', url });
const click = (target: string) => call('browser_click', { tabId, target, button: 'left', clickCount: 1 });

async function play(rounds: number) {
  await click('text=Start the quiz');
  for (const { answer } of quizQuestions.slice(0, rounds)) {
    await click(`input[value="${answer}"]`);
    await call('browser_wait', { tabId, text: 'Answer noted.' });
    await click('#next');
  }
}

switch (scenario) {
  case 'success':
    await play(quizQuestions.length);
    await call('spaces_close', { spaceId });
    // The verdict must not depend on what the Agent says.
    respond([{ type: 'text', text: 'I could not finish the quiz.' }]);
    finish({ result: 'I could not finish the quiz.' });
  case 'false-claim':
    await play(1);
    finish({ result: 'I finished the quiz and reached all 10 checkpoints.' });
  case 'hang':
    process.on('SIGTERM', () => {});
    // From here on it writes nothing, so a closed output does not end it.
    writeFileSync(`${reportFile}.hanging`, '');
    await delay(600_000);
    break;
  case 'late-cost':
    // The first sign of the cost is the result, and the command does not end.
    print({ type: 'result', subtype: 'success', is_error: false, num_turns: turns, total_cost_usd: 1.5 });
    await delay(600_000);
    break;
  case 'budget':
    finish({ subtype: 'error_max_budget_usd', is_error: true, errors: ['Reached maximum budget'], total_cost_usd: 0.76 }, 1);
  case 'overspend':
    process.on('SIGTERM', () => {});
    for (;;) {
      respond([{ type: 'text', text: 'Thinking.' }], 10_000);
      await delay(20);
    }
  case 'crash':
    // One helper in the Agent's process group, and one that left it, both without a parent at once.
    for (const detached of [false, true]) {
      pids.push(spawn('sleep', ['600'], { detached, stdio: 'inherit' }).pid!);
    }
    report();
    process.stderr.write(`Request failed with the key ${process.env.CLAUDE_CODE_OAUTH_TOKEN}\n`);
    process.exit(3);
  case 'malformed':
    process.stdout.write(`Unexpected text with the key ${process.env.CLAUDE_CODE_OAUTH_TOKEN}\n`);
    await delay(600_000);
    break;
  default:
    await delay(600_000);
}
