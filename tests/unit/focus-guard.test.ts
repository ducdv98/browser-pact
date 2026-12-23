import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { now, releaseDirectory } from './g5-fixtures.ts';

const focusModule = '../../broker/focus-guard.ts';
const schema = 'org.gnome.desktop.wm.preferences';
const key = 'focus-new-windows';
const get = ['get', schema, key];
const set = (value: string) => ['set', schema, key, value];

async function fixture(t: TestContext, runtime: {
  enabled?: boolean; platform?: string; session?: string; desktop?: string; initial?: string;
} = {}) {
  const { createFocusGuard }: {
    createFocusGuard(options: {
      home: string; platform: string; env: NodeJS.ProcessEnv; enabled: boolean; now: () => number;
      run(command: string, args: string[]): Promise<string>;
    }): {
      quiet(request: { id: number; ms: number; expires?: number }): Promise<boolean>;
      release(id: number): Promise<void>;
      repair(): Promise<void>;
      close(): Promise<void>;
    };
  } = await import(focusModule);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const home = releaseDirectory(t);
  const record = join(home, 'run/focus-guard.json');
  mkdirSync(join(home, 'run'), { mode: 0o700 });
  const settings = { current: runtime.initial ?? 'smart' };
  const commands: string[][] = [];
  /** A set of this value fails, before or after the setting changed. */
  const fault: { value?: string; applied?: boolean } = {};
  const create = (changes: typeof runtime = {}) => createFocusGuard({
    home, platform: runtime.platform ?? 'linux', enabled: changes.enabled ?? runtime.enabled ?? true, now: Date.now,
    env: { XDG_SESSION_TYPE: changes.session ?? runtime.session ?? 'wayland', XDG_CURRENT_DESKTOP: runtime.desktop ?? 'GNOME' },
    async run(command, args) {
      commands.push([command, ...args]);
      assert.equal(command, 'gsettings');
      if (args[0] === 'get') {
        assert.deepEqual(args, get);
        return `'${settings.current}'\n`;
      }
      assert.ok(args[3] === 'strict' || args[3] === 'smart');
      assert.deepEqual(args, set(args[3]));
      if (args[3] === 'strict') {
        assert.equal(statSync(record).mode & 0o777, 0o600);
        assert.equal(JSON.parse(readFileSync(record, 'utf8')).original, 'smart');
      }
      const failed = fault.value === args[3];
      if (!failed || fault.applied) settings.current = args[3];
      if (failed) throw new Error('gsettings failed');
      return '';
    },
  });
  const guard = create();
  return {
    guard, create, settings, record, commands, fault,
    async advance(ms: number) {
      t.mock.timers.tick(ms);
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

test('uses the fixed gsettings command and restores the original setting when the lease ends', async (t) => {
  const { guard, settings, record, commands, advance } = await fixture(t);
  const quiet = { id: 7, ms: 1_000, payload: 'untrusted extension text' };
  assert.equal(await guard.quiet(quiet), true);
  assert.equal(settings.current, 'strict');
  assert.deepEqual(commands.slice(0, 2), [['gsettings', ...get], ['gsettings', ...set('strict')]]);
  await advance(999);
  assert.equal(settings.current, 'strict');
  await advance(1);
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
});

test('bounds the setting change to three seconds and ignores an expired request', async (t) => {
  const { guard, settings, commands, advance } = await fixture(t);
  assert.equal(await guard.quiet({ id: 1, ms: 1_000, expires: Date.now() - 1 }), false);
  assert.deepEqual(commands, []);
  assert.equal(await guard.quiet({ id: 2, ms: 3_000 }), true);
  await advance(2_999);
  assert.equal(settings.current, 'strict');
  await advance(1);
  assert.equal(settings.current, 'smart');
});

test('waiting requests expire after 1.5 seconds and cannot extend the active lease', async (t) => {
  const { guard, settings, advance } = await fixture(t);
  assert.equal(await guard.quiet({ id: 1, ms: 3_000 }), true);
  const waiting = guard.quiet({ id: 2, ms: 1_000 });
  await advance(1_501);
  assert.equal(await waiting, false);
  assert.equal(settings.current, 'strict');
  await guard.release(1);
  assert.equal(settings.current, 'smart');
});

test('a Person changing the setting during a lease keeps their new value', async (t) => {
  const { guard, settings, commands, record } = await fixture(t);
  await guard.quiet({ id: 1, ms: 1_000 });
  settings.current = 'smart';
  await guard.release(1);
  assert.equal(settings.current, 'smart');
  assert.equal(commands.filter(([, operation]) => operation === 'set').length, 1);
  assert.equal(existsSync(record), false);
});

test('restores an interrupted lease on Broker restart, and restores promptly on shutdown', async (t) => {
  const { guard, create, settings, record, advance } = await fixture(t);
  await guard.quiet({ id: 1, ms: 1_000 });
  const restarted = create();
  await restarted.repair();
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
  await restarted.quiet({ id: 2, ms: 3_000 });
  const shutdown = restarted.close();
  await advance(800);
  await shutdown;
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
  await guard.close();
});

for (const [name, changes] of [['turned off', { enabled: false }], ['in an X11 session', { session: 'x11' }]] as const) {
  test(`a guard that is ${name} still undoes the change of a crashed Broker, and nothing else`, async (t) => {
    const { guard, create, settings, record, commands } = await fixture(t);
    await guard.quiet({ id: 1, ms: 1_000 });
    const restarted = create(changes);
    await restarted.repair();
    assert.equal(settings.current, 'smart');
    assert.equal(existsSync(record), false);
    commands.length = 0;
    await restarted.repair();
    assert.deepEqual(commands, []);
  });
}

test('a repair that fails is tried again at the next Broker start', async (t) => {
  const { guard, create, settings, record, fault } = await fixture(t);
  await guard.quiet({ id: 1, ms: 1_000 });
  fault.value = 'smart';
  await create().repair();
  assert.equal(settings.current, 'strict');
  assert.equal(existsSync(record), true);
  delete fault.value;
  await create().repair();
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
});

test('a restore that fails is made good by the next lease', async (t) => {
  const { guard, settings, record, fault } = await fixture(t);
  await guard.quiet({ id: 1, ms: 1_000 });
  fault.value = 'smart';
  await guard.release(1);
  assert.equal(settings.current, 'strict');
  delete fault.value;
  assert.equal(await guard.quiet({ id: 2, ms: 1_000 }), true);
  await guard.release(2);
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
});

test('a change that takes effect but reports an error is undone', async (t) => {
  const { guard, settings, record, fault } = await fixture(t);
  Object.assign(fault, { value: 'strict', applied: true });
  assert.equal(await guard.quiet({ id: 1, ms: 1_000 }), false);
  assert.equal(settings.current, 'smart');
  assert.equal(existsSync(record), false);
});

test('leaves an already strict setting alone', async (t) => {
  const { guard, settings, commands, record } = await fixture(t, { initial: 'strict' });
  assert.equal(await guard.quiet({ id: 1, ms: 1_000 }), true);
  await guard.release(1);
  assert.equal(settings.current, 'strict');
  assert.ok(commands.every(([, operation]) => operation === 'get'));
  assert.equal(existsSync(record), false);
});

for (const [name, runtime] of [
  ['by settings', { enabled: false }], ['under X11', { session: 'x11' }],
  ['outside GNOME', { desktop: 'KDE' }], ['on macOS', { platform: 'darwin' }],
] as const) {
  test(`the guard is off ${name}`, async (t) => {
    const { guard, commands } = await fixture(t, runtime);
    assert.equal(await guard.quiet({ id: 1, ms: 1_000 }), false);
    assert.deepEqual(commands, []);
  });
}

test('only the extension link can ask the Broker for a quiet lease', async (t) => {
  const { guard, settings } = await fixture(t);
  const { fakeExtension, token } = await import('./g5-broker.ts');
  const { temporaryHome, connectPeer, within } = await import('./broker-wire.ts');
  const { PROTOCOL_VERSION } = await import('../../shared/protocol.ts');
  const { writeFileSync } = await import('node:fs');
  const state = temporaryHome(t);
  writeFileSync(join(state.home, 'token'), token, { mode: 0o600 });
  const extension = fakeExtension();
  const brokerModule = '../../broker/broker.ts';
  const { startBroker }: {
    startBroker(options: { home: string; native: typeof extension.native; focusGuard: typeof guard }):
      Promise<{ close(): Promise<void> }>;
  } = await import(brokerModule);
  const broker = await startBroker({ home: state.home, native: extension.native, focusGuard: guard });
  state.defer(() => broker.close());
  extension.send({ t: 'ready', extensionVersion: '0.0.1', protocol: PROTOCOL_VERSION, layout: 'dev' });
  const peer = await connectPeer(state, join(state.home, 'run/broker.sock'));
  peer.send({ t: 'hello', token, protocol: PROTOCOL_VERSION, agentKey: 'focus-fixture', agentName: 'Fixture Agent' });
  await peer.receive('welcome');
  peer.send({ t: 'req', id: 1, op: 'quiet', args: { ms: 1_000 } });
  const reply = await peer.receive('res');
  assert.equal(reply.ok, false);
  assert.equal(settings.current, 'smart');

  const quietDone = Promise.withResolvers<unknown>();
  const send = extension.native.send;
  extension.native.send = (message) => {
    if (message.t === 'quietDone') quietDone.resolve(message);
    return send(message);
  };
  extension.send({ t: 'quiet', id: 2, ms: 1_000 });
  assert.deepEqual(await within(quietDone.promise, 'quiet lease reply'), { t: 'quietDone', id: 2, ok: true });
  assert.equal(settings.current, 'strict');
});

/** The extension's side, with a Broker that answers as the test says and a compositor that refuses the focus. */
async function client(t: TestContext) {
  const { createFocusClient } = await import('../../extension/src/background/focus-client.ts');
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  let activations = 0;
  globalThis.chrome = { windows: { update: async () => { activations++; return { focused: false }; } } } as never;
  const asked: number[] = [];
  const focus = createFocusClient();
  focus.configure({ focusGuard: true, display: 'wayland' }, (message) => {
    if (message.t === 'quiet') asked.push(message.id);
  });
  return { focus, asked, activations: () => activations };
}

test('windows still open quietly after the compositor refused to activate one twice', async (t) => {
  const { focus, asked, activations } = await client(t);
  for (let press = 0; press < 3; press++) await focus.activateBeforePress(1);
  assert.equal(activations(), 2);
  const opening = focus.quietBeforeWindow();
  assert.equal(asked.length, 1);
  focus.quietDone(asked[0], true);
  await opening;
});

test('two refused leases in a row stop the requests; windows that wait for one another do not', async (t) => {
  const { focus, asked } = await client(t);
  const answer = async (...answers: boolean[]) => {
    const first = asked.length;
    const opening = answers.map(() => focus.quietBeforeWindow());
    assert.equal(asked.length, first + answers.length);
    for (const [index, ok] of answers.entries()) {
      focus.quietDone(asked[first + index], ok);
      await opening[index];
    }
  };
  await answer(true, false, false, false);
  await answer(true);
  await answer(false);
  await answer(true);
  await answer(false);
  await answer(false);
  await focus.quietBeforeWindow();
  assert.equal(asked.length, 9);
});

test('a request that loses the turn to another waits again and never says yes or no while the setting is open', async (t) => {
  const { guard, settings } = await fixture(t);
  await guard.quiet({ id: 1, ms: 1_000 });
  const answers: string[] = [];
  const waiting = [2, 3].map((id) => guard.quiet({ id, ms: 1_000 }).then((ok) => { answers.push(`${id} ${ok} ${settings.current}`); }));
  await guard.release(1);
  await waiting[0];
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(answers, ['2 true strict']);
  await guard.release(2);
  await waiting[1];
  assert.deepEqual(answers, ['2 true strict', '3 true strict']);
  await guard.release(3);
  assert.equal(settings.current, 'smart');
});

test('a lease that fails lets the next one try at once', async (t) => {
  const { guard, fault } = await fixture(t);
  fault.value = 'strict';
  const first = guard.quiet({ id: 1, ms: 1_000 });
  const second = guard.quiet({ id: 2, ms: 1_000 });
  assert.equal(await first, false);
  assert.equal(await second, false);
});

test('a second Broker leaves the setting to the one that serves', async (t) => {
  const { temporaryHome } = await import('./broker-wire.ts');
  const { fakeExtension } = await import('./g5-broker.ts');
  const { startBroker } = await import('../../broker/broker.ts');
  const state = temporaryHome(t);
  let repairs = 0;
  const start = () => startBroker({
    home: state.home, native: fakeExtension().native as never,
    focusGuard: { available: true, repair: async () => { repairs++; }, close: async () => {} } as never,
  });
  const serving = await start();
  state.defer(() => serving.close());
  assert.equal(repairs, 1);
  const second = await start();
  state.defer(() => second.close());
  assert.equal(repairs, 1);
});
