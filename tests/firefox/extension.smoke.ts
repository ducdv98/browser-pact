import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildExtension } from '../../scripts/build-extension.ts';
import { FIREFOX_EXTENSION_ID } from '../../shared/identity.ts';

type Reply = { type: 'success'; result: unknown } | { type: 'error'; error: string; message: string };
type Context = { context: string; url: string };
type Evaluation = { type: string; result?: { value?: string }; exceptionDetails?: unknown };

test('Firefox installs the extension cleanly and opens the Overview', { timeout: 40_000 }, async (t) => {
  const executable = process.env.BROWSER_PACT_FIREFOX;
  assert.ok(executable, 'Set BROWSER_PACT_FIREFOX to the Firefox executable.');

  const work = await mkdtemp(join(tmpdir(), 'browser-pact-firefox-'));
  const profile = join(work, 'profile');
  const extension = join(work, 'extension-firefox');
  let stopBrowser: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await stopBrowser?.();
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
  await mkdir(profile);
  await writeFile(join(profile, 'user.js'), [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.page", 0);',
    'user_pref("browser.tabs.warnOnClose", false);',
    // Extension pages log here even before BiDi has a target for them.
    'user_pref("devtools.console.stdout.content", true);',
    '',
  ].join('\n'));
  await buildExtension(extension, 'firefox');

  const child = spawn(executable, ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'], {
    // Allow BiDi to invoke the browser's toolbar button in this disposable profile.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const browserExited = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const group = child.pid === undefined ? undefined : -child.pid;
  function signalGroup(signal: NodeJS.Signals) {
    if (group === undefined) return;
    try {
      process.kill(group, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  stopBrowser = async () => {
    try {
      signalGroup('SIGTERM');
      await Promise.race([browserExited, delay(3_000, undefined, { ref: false })]);
      // A descendant can outlive the browser and close its copy of the output pipes.
      signalGroup('SIGKILL');
      await Promise.race([browserExited, delay(1_000, undefined, { ref: false })]);
    } finally {
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    }
  };

  let browserLog = '';
  const started = Promise.withResolvers<string>();
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      browserLog += chunk;
      const server = /WebDriver BiDi listening on (ws:\/\/[^\s]+)\s/.exec(browserLog)?.[1];
      if (server) started.resolve(server);
    });
  }
  child.once('error', started.reject);
  child.once('exit', () => started.reject(new Error(`Firefox exited before providing a WebDriver BiDi address:\n${browserLog}`)));

  const socket = new WebSocket(new URL('/session', await started.promise));
  t.after(() => socket.close());
  await once(socket, 'open', { signal: t.signal });
  let sequence = 0;
  const extensionErrors: string[] = [];
  const replies = new Map<number, ReturnType<typeof Promise.withResolvers<Reply>>>();
  socket.addEventListener('close', () => {
    for (const reply of replies.values()) reply.reject(new Error('Firefox closed the WebDriver BiDi connection.'));
    replies.clear();
  });
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.type === 'event' && message.method === 'log.entryAdded' && message.params.level === 'error') {
      extensionErrors.push(message.params.text ?? JSON.stringify(message.params));
    }
    if (message.id !== undefined) {
      replies.get(message.id)?.resolve(message);
      replies.delete(message.id);
    }
  });
  async function command<T>(method: string, params: object): Promise<T> {
    const id = ++sequence;
    const reply = Promise.withResolvers<Reply>();
    replies.set(id, reply);
    socket.send(JSON.stringify({ id, method, params }));
    const response = await reply.promise;
    if (response.type === 'error') throw new Error(`${method}: ${response.error}: ${response.message}`);
    return response.result as T;
  }

  const session = await command<{ capabilities: { browserVersion: string } }>('session.new', { capabilities: {} });
  assert.ok(Number.parseInt(session.capabilities.browserVersion, 10) >= 162, session.capabilities.browserVersion);
  await command('session.subscribe', { events: ['log.entryAdded'] });
  const { contexts } = await command<{ contexts: Context[] }>('browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 });
  const browser = contexts.find(({ url }) => url === 'chrome://browser/content/browser.xhtml');
  assert.ok(browser, 'Firefox did not open a browser window.');

  const hostRoot = join(work, 'native-manifests');
  await mkdir(hostRoot);
  const isolatedHosts = await command<Evaluation>('script.evaluate', {
    target: { context: browser.context }, awaitPromise: false,
    expression: `(() => {
      const directory = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);
      directory.initWithPath(${JSON.stringify(hostRoot)});
      for (const key of ['XREUserNativeManifests', 'XRESysNativeManifests']) {
        if (Services.dirsvc.has(key)) Services.dirsvc.undefine(key);
        Services.dirsvc.set(key, directory);
      }
    })()`,
  });
  assert.equal(isolatedHosts.type, 'success', JSON.stringify(isolatedHosts.exceptionDetails));
  const installed = await command<{ extension: string }>('webExtension.install', {
    extensionData: { type: 'path', path: extension },
  });
  assert.equal(installed.extension, FIREFOX_EXTENSION_ID);
  const widgetId = FIREFOX_EXTENSION_ID.replace(/[^a-z0-9_-]/g, '_') + '-browser-action';
  const click = await command<Evaluation>('script.evaluate', {
    target: { context: browser.context }, awaitPromise: false,
    expression: `(() => {
      const id = ${JSON.stringify(widgetId)};
      CustomizableUI.addWidgetToArea(id, CustomizableUI.AREA_NAVBAR);
      const widget = CustomizableUI.getWidget(id).forWindow(window).node;
      widget.querySelector('.webextension-browser-action').click();
    })()`,
  });
  assert.equal(click.type, 'success', JSON.stringify(click.exceptionDetails));

  const deadline = Date.now() + 5_000;
  let overview: Context | undefined;
  while (!overview && Date.now() < deadline) {
    const tree = await command<{ contexts: Context[] }>('browsingContext.getTree', { maxDepth: 0 });
    overview = tree.contexts.find(({ url }) => /^moz-extension:\/\/[^/]+\/overview\.html$/.test(url));
    if (!overview) await delay(100, undefined, { signal: t.signal });
  }
  assert.ok(overview, `The toolbar button did not open the Overview.\n${browserLog}`);

  const evaluation = await command<Evaluation>('script.evaluate', {
    target: { context: overview.context }, awaitPromise: true,
    expression: `(async () => {
      if (document.readyState !== 'complete') {
        await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
      }
      const reply = await chrome.runtime.sendMessage({ type: 'overview-action', action: 'restore', spaceId: 1 });
      const saved = await chrome.runtime.sendMessage({ type: 'overview-action', action: 'list-saved' });
      const browserStatus = document.querySelector('#browser-status');
      for (let attempt = 0; !browserStatus?.textContent && attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return JSON.stringify({
        title: document.title,
        heading: document.querySelector('h1')?.textContent,
        browser: browserStatus?.textContent,
        broker: document.querySelector('#broker-status')?.textContent,
        status: document.querySelector('#connection-status')?.textContent,
        canCreate: !document.querySelector('#spaces')?.hidden,
        reply,
        saved,
        nativeMessaging: await chrome.permissions.contains({ permissions: ['nativeMessaging'] }),
      });
    })()`,
  });
  assert.equal(evaluation.type, 'success', JSON.stringify(evaluation.exceptionDetails));
  const state = JSON.parse(evaluation.result?.value ?? 'null');

  // The Browser Console includes background event page errors that BiDi's tab log does not see.
  const extensionRoot = overview.url.replace(/overview\.html$/, '');
  const browserConsole = await command<Evaluation>('script.evaluate', {
    target: { context: browser.context }, awaitPromise: false,
    expression: `JSON.stringify(Services.console.getMessageArray().filter(message =>
        message instanceof Ci.nsIScriptError && !(message.flags & Ci.nsIScriptError.warningFlag)
        && message.sourceName?.startsWith(${JSON.stringify(extensionRoot)})).map(message => message.toString()))`,
  });
  assert.equal(browserConsole.type, 'success', JSON.stringify(browserConsole.exceptionDetails));
  assert.deepEqual(JSON.parse(browserConsole.result?.value ?? 'null'), []);
  assert.deepEqual(extensionErrors, []);
  assert.doesNotMatch(browserLog, /Extension error|Reading manifest:|JavaScript error: .*moz-extension:/i);
  assert.doesNotMatch(browserLog, /^console\.error:/m);
  assert.equal(state.title, 'Spaces · browser-pact');
  assert.equal(state.heading, 'Spaces');
  assert.equal(state.browser, 'Firefox', JSON.stringify(state));
  // The line of a lost connection keeps its first text and is hidden.
  assert.equal(state.status, 'Reconnecting to Spaces…');
  assert.equal(state.canCreate, true);
  assert.equal(state.reply.ok, false);
  // Restore works in Firefox, and there is no Saved Space in a new profile.
  assert.equal(state.reply.code, 'SPACE_NOT_FOUND');
  assert.match(state.reply.error, /Saved Space 1 was not found/);
  assert.deepEqual(state.saved, { ok: true, spaces: [], agents: [] });
  assert.equal(state.nativeMessaging, true);
  assert.equal(state.broker, 'Broker disconnected');
  for (const file of ['overlay.js', 'panel.js']) assert.ok((await stat(join(extension, file))).size > 0);
  await command('session.end', {});
});
