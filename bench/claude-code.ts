/** Runs Claude Code once without interaction, with only the browser-pact tools, inside fixed limits. */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { MCP_SERVER_NAME } from '../shared/identity.ts';

export const agentModel = 'claude-sonnet-5-6';
/** US dollars per million tokens of that model, from https://platform.claude.com/docs/en/about-claude/pricing. */
const prices = { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 };
/** The command stops itself at this part of the cost limit, which leaves room for its last response. */
const ownBudget = 0.75;
const maxTurns = 80;
const maxOutputTokens = 8192;
/** An Agent that has not ended this long after SIGTERM gets SIGKILL. */
const graceMs = 1_000;
const maxTranscriptLength = 64 * 1024 * 1024;

const toolPrefix = `mcp__${MCP_SERVER_NAME}__`;

const count = z.number().nonnegative().nullish();
const usageSchema = z.object({
  input_tokens: count, output_tokens: count, cache_read_input_tokens: count, cache_creation_input_tokens: count,
  cache_creation: z.object({ ephemeral_5m_input_tokens: count, ephemeral_1h_input_tokens: count }).nullish(),
});
type Usage = Partial<z.infer<typeof usageSchema>>;
const responseSchema = z.object({ id: z.string(), model: z.string(), usage: usageSchema });
const initSchema = z.object({
  tools: z.array(z.string()),
  mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })),
  plugins: z.array(z.object({ name: z.string(), source: z.string().optional() })),
  claude_code_version: z.string(),
});
const resultSchema = z.object({
  subtype: z.string(), is_error: z.boolean(), num_turns: z.number().nonnegative(), total_cost_usd: z.number().nonnegative(),
});
const messageSchema = z.looseObject({ type: z.string(), subtype: z.string().optional() });
const streamEventSchema = z.object({ event: z.looseObject({ type: z.string() }) });

/** Adds up what the responses cost. Each response counts once; later figures for it replace earlier ones. */
export function createSpendMeter() {
  const responses = new Map<string, Usage>();
  return {
    add(id: string, usage: Usage) {
      const known = responses.get(id) ?? {};
      const merged: Usage = { ...known };
      for (const [name, value] of Object.entries(usage)) {
        if (value !== null && value !== undefined) Object.assign(merged, { [name]: value });
      }
      // Whole messages repeat the count from the start of the response, so a count never goes down.
      merged.output_tokens = Math.max(known.output_tokens ?? 0, usage.output_tokens ?? 0);
      responses.set(id, merged);
    },
    get usd() {
      let total = 0;
      for (const usage of responses.values()) {
        const written1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
        const written5m = Math.max(0, (usage.cache_creation_input_tokens ?? 0) - written1h);
        total += (usage.input_tokens ?? 0) * prices.input + (usage.output_tokens ?? 0) * prices.output +
          (usage.cache_read_input_tokens ?? 0) * prices.cacheRead + written5m * prices.cacheWrite5m + written1h * prices.cacheWrite1h;
      }
      return total / 1e6;
    },
  };
}

/** What makes a session other than one with only the browser-pact tools; undefined when nothing does. */
export function setupProblem({ tools, mcp_servers: servers, plugins }: Omit<z.infer<typeof initSchema>, 'claude_code_version'>) {
  // No option removes EndConversation while another tool is left. It only ends the conversation.
  const others = tools.filter((name) => !name.startsWith(toolPrefix) && name !== 'EndConversation');
  if (others.length) return `other tools: ${others.join(', ')}`;
  const otherServers = servers.filter(({ name }) => name !== MCP_SERVER_NAME).map(({ name }) => name);
  if (otherServers.length) return `other MCP servers: ${otherServers.join(', ')}`;
  // Claude Code lists its own parts as plugins. Only an installed one is the person's.
  const installed = plugins.filter(({ source }) => !source?.endsWith('@builtin'));
  if (installed.length) return `plugins: ${installed.map(({ name }) => name).join(', ')}`;
  const status = servers[0]?.status ?? 'missing';
  if (status !== 'connected') return `the ${MCP_SERVER_NAME} MCP server is ${status}`;
  if (!tools.some((name) => name.startsWith(toolPrefix))) return `no ${MCP_SERVER_NAME} tool`;
  return undefined;
}

async function processes() {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-A', '-ww', '-o', 'pid=,ppid=,pgid=,stat=,command='],
    { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.split('\n').flatMap((line) => {
    const [, pid, parent, group, state, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    return pid && !state.startsWith('Z') ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), command }] : [];
  });
}

function signalIfPresent(id: number, signal: NodeJS.Signals) {
  try {
    process.kill(id, signal);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // macOS answers EPERM for processes that have exited but are not reaped yet.
    if (code !== 'ESRCH' && !(code === 'EPERM' && process.platform === 'darwin')) throw error;
  }
}

/** Whether a process inherited the Agent's environment, which names its folder. macOS hides this for its own programs. */
function inherited(pid: number, directory: string) {
  try {
    return process.platform === 'linux' && readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`=${directory}/`);
  } catch {
    return false; // It has ended, or belongs to another user.
  }
}

/** On macOS, the processes that work in the Agent's folder, as each one does that it starts and that does not leave it. */
async function workingIn(directory: string) {
  if (process.platform !== 'darwin') return new Set<number>();
  // lsof also fails when it could not look at every process, and has printed the others.
  const { stdout } = await promisify(execFile)('/usr/sbin/lsof', ['-w', '-a', '-u', String(process.getuid!()), '-d', 'cwd', '-F', 'pn'],
    { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  const found = new Set<number>();
  // Without its folder, the other signs still count.
  if (!existsSync(directory)) return found;
  const folder = `${realpathSync(directory)}/`;
  let pid = 0;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && `${line.slice(1)}/`.startsWith(folder)) found.add(pid);
  }
  return found;
}

/**
 * Watches the processes that the Agent starts, so that one which leaves its group is still found.
 * Without the Agent's pid, its command line and environment have to give it away.
 */
function watchFamily(agent: number | undefined, directory: string) {
  const seen = new Map<number, string>();
  async function look() {
    const [all, inFolder] = await Promise.all([processes(), workingIn(directory)]);
    const alive = new Set(all.filter(({ pid, group, command }) =>
      pid === agent || group === agent || command.includes(`${directory}/`) ||
      seen.get(pid) === command || inFolder.has(pid) || inherited(pid, directory)).map(({ pid }) => pid));
    for (let size = 0; size !== alive.size;) {
      size = alive.size;
      for (const { pid, parent } of all) if (alive.has(parent)) alive.add(pid);
    }
    alive.delete(process.pid);
    for (const { pid, command } of all) if (alive.has(pid)) seen.set(pid, command);
    return [...alive];
  }
  let watching = true;
  const watch = (async () => {
    while (watching) {
      await look().catch(() => {});
      await delay(500);
    }
  })();
  return async function end() {
    watching = false;
    await watch;
    for (let attempt = 0; attempt < 80; attempt++) {
      const left = await look();
      if (!left.length) return;
      for (const pid of left) signalIfPresent(pid, 'SIGKILL');
      await delay(25);
    }
    throw new Error(`Processes of the Agent are still present: ${(await look()).join(', ')}`);
  };
}

/**
 * Starts a process that ends the Agent when this one is gone, even after SIGKILL, which nothing can catch:
 * the input of the guard then closes. It starts before the Agent, and learns its pid when there is one.
 */
function startGuard(directory: string) {
  const guard = spawn(process.execPath, [fileURLToPath(import.meta.url), directory], {
    detached: true, stdio: ['pipe', 'ignore', 'ignore'],
  });
  guard.stdin!.on('error', () => {});
  const ended = new Promise<void>((resolve) => { guard.once('close', () => resolve()).once('error', () => resolve()); });
  return {
    watch(agent: number) { guard.stdin!.write(String(agent)); },
    async end() {
      guard.kill('SIGKILL');
      await ended;
    },
  };
}

export type AgentRun = Awaited<ReturnType<typeof runClaudeCode>>;

/**
 * `directory` must be new: it holds the Agent's home, settings and working folder, and its name marks its processes.
 * The result says how the run ended, never whether the Agent did its task.
 */
export async function runClaudeCode({ claude, prompt, credential, directory, mcpServer, limits, signal }: {
  /** The `claude` executable. */
  claude: string;
  prompt: string;
  /** A token of a Claude subscription, from `claude setup-token`. */
  credential: string;
  directory: string;
  mcpServer: { command: string; args: string[]; env: Record<string, string> };
  limits: { ms: number; usd: number };
  /** Stops the Agent when the person stops the benchmark. */
  signal: AbortSignal;
}) {
  const home = join(directory, 'home');
  const work = join(directory, 'work');
  const temporary = join(directory, 'tmp');
  for (const folder of [home, work, temporary]) mkdirSync(folder, { recursive: true });
  const mcpConfig = join(directory, 'mcp.json');
  // The server ignores its argument. It marks the process as one of this run.
  const args = [...mcpServer.args, `${directory}/`];
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { type: 'stdio', ...mcpServer, args } } }));
  signal.throwIfAborted();

  const guard = startGuard(directory);
  const start = performance.now();
  const child = spawn(claude, [
    '-p', prompt,
    '--model', agentModel,
    // Nothing of the person who runs it: the folders below are new, so there are no hooks, plugins, memory or MCP
    // servers of theirs, and restricted mode reads no settings file. Bare mode would refuse a subscription's token.
    '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--no-session-persistence',
    '--mcp-config', mcpConfig,
    // No built-in tool, and no question for a tool of ours. Anything else is denied.
    '--tools', '', '--allowedTools', `${toolPrefix}*`, '--permission-mode', 'dontAsk',
    '--max-budget-usd', String(limits.usd * ownBudget), '--max-turns', String(maxTurns),
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  ], {
    cwd: work, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, LANG: process.env.LANG, HOME: home, TMPDIR: temporary,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CLAUDE_CODE_OAUTH_TOKEN: credential,
      // MCP servers get only the environment in their configuration, so not the credential.
      CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ENABLE_TOOL_SEARCH: 'false',
      FORCE_PROMPT_CACHING_5M: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
    },
  });

  const meter = createSpendMeter();
  const models = new Set<string>();
  let output = '';
  let errors = '';
  let unread = '';
  let outcome: string | undefined;
  let detail: string | undefined;
  let session: z.infer<typeof initSchema> | undefined;
  let result: z.infer<typeof resultSchema> | undefined;
  let currentResponse = '';
  let kill: NodeJS.Timeout | undefined;

  /** The first reason stands. */
  function stop(reason: string, why?: string) {
    if (outcome) return;
    outcome = reason;
    detail = why;
    if (!child.pid) return;
    signalIfPresent(-child.pid, 'SIGTERM');
    kill = setTimeout(() => signalIfPresent(-child.pid!, 'SIGKILL'), graceMs);
  }

  function noteResponse(response: z.infer<typeof responseSchema>) {
    // Claude Code writes its own notices as messages of this model.
    if (response.model === '<synthetic>') return;
    models.add(response.model);
    meter.add(response.id, response.usage);
    if (response.model !== agentModel) stop('other model', `${response.model} answered, not ${agentModel}`);
  }

  function readMessage(line: string) {
    const message = messageSchema.parse(JSON.parse(line));
    if (message.type === 'system' && message.subtype === 'init') {
      session = initSchema.parse(message);
      const problem = setupProblem(session);
      if (problem) stop('wrong setup', problem);
    } else if (message.type === 'system' && message.subtype?.startsWith('hook_')) {
      stop('wrong setup', 'a hook ran');
    } else if (message.type === 'assistant') {
      noteResponse(responseSchema.parse(message.message));
    } else if (message.type === 'stream_event') {
      const { event } = streamEventSchema.parse(message);
      if (event.type === 'message_start') {
        const response = responseSchema.parse(event.message);
        currentResponse = response.id;
        noteResponse(response);
      } else if (event.type === 'message_delta') {
        meter.add(currentResponse, usageSchema.parse(event.usage));
      }
    } else if (message.type === 'result') {
      result = resultSchema.parse(message);
    }
    const usd = Math.max(meter.usd, result?.total_cost_usd ?? 0);
    if (usd >= limits.usd) stop('cost limit', `it cost $${usd.toFixed(2)}`);
  }

  function readLine(line: string) {
    if (!line.trim()) return;
    try {
      readMessage(line);
    } catch {
      stop('malformed output', 'a line is not a message of the stream-json format');
    }
  }

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
    const lines = (unread + chunk).split('\n');
    unread = lines.pop()!;
    lines.forEach(readLine);
    if (output.length > maxTranscriptLength) {
      stop('malformed output', 'the output is too long');
      child.stdout.destroy();
    }
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    if (errors.length < maxTranscriptLength) errors += chunk;
  });

  const timer = setTimeout(() => stop('time limit', `${limits.ms / 1000} s are over`), limits.ms);
  const interrupt = () => stop('interrupted');
  signal.addEventListener('abort', interrupt, { once: true });
  if (child.pid) guard.watch(child.pid);
  const endFamily = watchFamily(child.pid, directory);
  let wallTimeMs: number;
  let status: string | number;
  try {
    const closed = new Promise<void>((resolve) => { child.once('close', () => resolve()); });
    status = await new Promise<string | number>((resolve, reject) => {
      child.once('error', (cause) => reject(new Error(`Cannot start ${claude}`, { cause })));
      child.once('exit', (code, endSignal) => resolve(code ?? endSignal!));
    });
    wallTimeMs = Math.ceil(performance.now() - start);
    // The cleanup is not the Agent's time.
    clearTimeout(timer);
    // A helper can hold the output open, so end those before reading the rest.
    await endFamily();
    if (!await Promise.race([closed.then(() => true), delay(2_000, false, { ref: false })])) {
      stop('crashed', 'a process outside its family still holds its output');
      child.stdout.destroy();
      child.stderr.destroy();
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(kill);
    signal.removeEventListener('abort', interrupt);
    await endFamily();
    // Last, so that the guard still ends a process that this one could not.
    await guard.end();
  }
  readLine(unread);

  if (!outcome) {
    if (!session || !result) stop('crashed', `it ended with ${status} before its result`);
    else if (result.subtype === 'error_max_budget_usd') stop('cost limit', 'the command reached its budget');
    else if (result.subtype === 'error_max_turns') stop('turn limit', `${maxTurns} turns are over`);
    else if (result.is_error || result.subtype !== 'success') stop('Agent error', result.subtype);
    else if (status !== 0) stop('crashed', `it ended with ${status} after its result`);
    else if (!models.size) stop('malformed output', 'no response names its model');
  }
  const clean = (text: string) => text.replaceAll(credential, '[credential]');
  return {
    outcome: outcome ?? 'finished',
    detail: detail && clean(detail),
    wallTimeMs,
    models: [...models].map(clean),
    version: session && clean(session.claude_code_version),
    turns: result?.num_turns,
    /** What the command reports, which is its own estimate. */
    costUsd: result?.total_cost_usd,
    /** What the responses seen so far cost. One that was cut off may cost more. */
    costAtLeastUsd: Math.round(meter.usd * 1e6) / 1e6,
    output: clean(output),
    errors: clean(errors),
  };
}

if (import.meta.main) {
  const directory = process.argv[2];
  const agent = await text(process.stdin);
  await watchFamily(agent ? Number(agent) : undefined, directory)();
}
