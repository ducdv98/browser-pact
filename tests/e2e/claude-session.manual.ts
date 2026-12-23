import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { shellQuote } from '../../broker/install.ts';
import { startDemoShop } from '../../demo/shop/server.ts';
import { buildRelease } from '../../scripts/build-release.ts';
import { startRelease } from '../../scripts/smoke-release.ts';
import { MCP_SERVER_NAME, STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { VERSION } from '../../shared/version.ts';
import { ChromePipe } from './chrome-pipe.ts';
import { makeEnvironment } from './harness.ts';
import type { ManualScript } from './manual-script.ts';

/** When a process started. With its id, this names the process even after the id is used again. */
const startTime = 'LC_ALL=C TZ=UTC ps -o lstart= -p';

/** Claude Code replaces the shell, so it keeps the process id that the shell writes down. */
function startScript(directory: string, work: string) {
  const path = (name: string) => shellQuote(join(directory, name));
  return [
    '#!/bin/sh',
    `cd ${shellQuote(work)} || exit`,
    `${startTime} "$$" > ${path('sessions')}/"$$" || exit`,
    // Its settings, history and login stay in this folder. The Person's own are not read or written.
    `export CLAUDE_CONFIG_DIR=${path('claude')} DISABLE_AUTOUPDATER=1 CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1`,
    // The session uses the login that the Person makes in it.
    'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN',
    `exec claude --mcp-config ${path('checkout/.mcp.json')} --strict-mcp-config --no-chrome --allowedTools 'mcp__${MCP_SERVER_NAME}__*'`,
    '',
  ].join('\n');
}

/** Claude sessions from the start script that still run. Claude Code may rename its process, so its command says nothing. */
async function openSessions(folder: string) {
  const found: number[] = [];
  for (const pid of await readdir(folder).catch(() => [])) {
    try {
      const started = execFileSync('/bin/sh', ['-c', `${startTime} ${Number(pid)}`], { encoding: 'utf8' });
      if (started === await readFile(join(folder, pid), 'utf8')) found.push(Number(pid));
    } catch { /* It has ended. */ }
  }
  return found;
}

/** The Broker, and MCP servers of sessions that have just ended. A program that only reads a file of the folder is not one. */
async function processesIn(folder: string) {
  const rows = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,stat=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return rows.split('\n').flatMap((row) => {
    const [, pid, command] = /^\s*(\d+)\s+[^Z\s]\S*\s+(.*)$/.exec(row) ?? [];
    return command?.startsWith(`${process.execPath} ${folder}/`) ? [Number(pid)] : [];
  });
}

/** Asks them to end, and after 3 seconds makes them. */
async function endAll(find: () => Promise<number[]>) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const pids = await find();
    if (!pids.length) return;
    for (const pid of pids) {
      try {
        process.kill(pid, attempt < 30 ? 'SIGTERM' : 'SIGKILL');
      } catch { /* It has just ended. */ }
    }
    await delay(100);
  }
}

/** A built release, installed in a folder of its own with its own Chrome, and a shop to work in. */
export async function withReleaseSession(run: (session: {
  directory: string; browser: ChromePipe; shopUrl: string;
  /** Starts Claude Code with the release's MCP server, in the terminal where the Person runs it. */
  startCommand: string;
}) => Promise<void>) {
  // A short path: the Broker's socket is in it.
  const directory = await mkdtemp('/tmp/bp-session-');
  const sessions = join(directory, 'sessions');
  let browser: ChromePipe | undefined;
  let shop: Awaited<ReturnType<typeof startDemoShop>> | undefined;
  let cleaning: Promise<void> | undefined;
  const cleanUp = () => cleaning ??= (async () => {
    try {
      // First what costs money.
      await endAll(() => openSessions(sessions));
      await Promise.all([browser?.stop(), shop?.close()]);
      await endAll(() => processesIn(directory));
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  })();
  // A setup that is still at work would write files again after the cleanup.
  let settingUp: Promise<unknown> = Promise.resolve();
  let stopping = false;
  const interrupted = () => {
    stopping = true;
    void settingUp.catch(() => undefined).then(cleanUp).finally(() => process.exit(1));
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, interrupted);
  async function setUp() {
    const { profile, hostDir, env } = await makeEnvironment(directory);
    const home = env[STATE_FOLDER_ENV]!;
    const work = join(directory, 'work');
    await Promise.all([sessions, work, join(directory, 'claude')].map((path) => mkdir(path, { mode: 0o700 })));
    // A Console login can be kept outside this folder, and can end the Person's own login.
    await writeFile(join(directory, 'claude/settings.json'), '{"forceLoginMethod":"claudeai"}\n', { mode: 0o600 });
    // A published version must not replace the one under test.
    await writeFile(join(home, 'settings.json'), '{"autoUpdate":false}\n', { mode: 0o600 });
    const { tarballPath } = await buildRelease({ outputDir: join(directory, 'release'), tag: `v${VERSION}` });
    const binary = process.env.E2E_CHROME_BIN ?? (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
    const browserExecutable = binary.includes('/') ? resolve(binary) : binary;
    const platform = process.env.E2E_OZONE_PLATFORM;
    await startRelease({
      archive: tarballPath, directory, profile, hostDir, home, env, browserExecutable,
      headless: (process.env.E2E_HEADLESS ?? (process.platform === 'linux' ? '1' : '0')) === '1',
      timeoutMs: Number(process.env.E2E_CHROME_START_TIMEOUT_MS ?? 30_000),
      async launchBrowser(args, browserEnv) {
        const log = await open(join(directory, 'chrome.log'), 'a');
        try {
          browser = new ChromePipe(browserExecutable, [
            ...args, ...process.env.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
            ...platform ? [`--ozone-platform=${platform}`] : [],
          ], {
            ...browserEnv, ...platform === 'wayland' ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {},
          }, directory, log.fd);
          return browser;
        } finally {
          await log.close();
        }
      },
    });
    shop = await startDemoShop({ port: 0, bugs: 'off' });
    const startCommand = join(directory, 'start-claude');
    await writeFile(startCommand, startScript(directory, work), { mode: 0o700 });
    return { directory, browser: browser!, shopUrl: shop.url, startCommand };
  }
  try {
    const ready = setUp();
    settingUp = ready;
    const session = await ready;
    // The process is about to exit.
    if (stopping) await new Promise(() => {});
    await run(session);
  } finally {
    await cleanUp();
    for (const signal of signals) process.off(signal, interrupted);
  }
}

export default {
  item: 'manual-claude-session',
  title: 'Claude Code session with an installed release',
  points: {
    Task: 'A window opens with the shop. Its edge is red while Claude works, a labelled cursor shows each click, and the Dock names Claude Code. '
      + 'The cart ends with one Fernway Kettle, and Claude tells you the total of $48.00.',
    'Take over': 'Wait until Claude has clicked at least once, then press Take over in the Dock. The red edge goes away at once and the Dock '
      + 'offers Give back. Claude does nothing more in the page and says in the terminal that you have control. You can click in the page yourself. '
      + 'Leave the cart as it is, and do not press Give back yet.',
    'Give back': 'Press Give back in the Dock. If Claude has stopped, type "go on" in its terminal. The red edge returns and Claude finishes from '
      + 'where it was, without adding anything twice. The cart total is $226.80 with 1 kettle, 3 mug sets and 3 boards, and no order is placed.',
  },
  async run(operator) {
    operator.print([
      '',
      'COST: you will start a real Claude Code session. It uses your Claude login and may cost money: it counts towards',
      'your plan, or is billed to your account. This script never starts Claude by itself. Press Ctrl+C to stop here.',
      '',
      'Your browser profile, your Claude Code settings and your own browser-pact are not used. Claude gets an empty',
      'settings folder, so you sign in once more for this session. That folder is deleted at the end.',
      '',
      'Building and installing the release...',
    ].join('\n'));
    await withReleaseSession(async ({ browser, shopUrl, startCommand }) => {
      operator.tested({ browserVersion: (await browser.send<{ product: string }>('Browser.getVersion')).product });
      operator.print([
        '',
        `browser-pact ${VERSION} runs in a Chrome of its own. Open a second terminal and start Claude there:`,
        '',
        `  ${startCommand}`,
        '',
        'Sign in with your Claude subscription. Before you leave this script, also with Ctrl+C, type /logout in Claude:',
        'on macOS the login of the session is in the Keychain, where this script cannot remove it.',
        'Trust the folder when it asks. Then give Claude this task:',
        '',
        `  With browser-pact, open the shop at ${shopUrl} and put one Fernway Kettle in the cart. Leave the window open and tell me the cart total.`,
      ].join('\n'));
      await operator.check('Task');
      operator.print([
        '',
        'Give Claude this second task, and take over while it works:',
        '',
        '  In the same window, one step at a time and by clicking as a person does: add the mug set and the cutting board to the cart, '
          + 'set the quantity of each of these two to 3, apply the discount code WELCOME10, and calculate the shipping to ZIP 94103. Do not place the order.',
      ].join('\n'));
      await operator.check('Take over');
      operator.print('\nWhen Claude has finished this last point, type /logout there. Then answer here.');
      await operator.check('Give back');
      operator.print('\nClosing Chrome and any Claude session that is still open...');
    });
  },
} satisfies ManualScript;
