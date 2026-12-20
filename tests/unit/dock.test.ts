import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentLabel, dockView, validDockPosition } from '../../extension/src/dock.ts';
import type { DockState } from '../../extension/src/dock.ts';
import * as dock from '../../extension/src/dock.ts';
import { missingFeature } from '../e2e/placeholder.ts';

const driving: DockState = {
  control: 'AGENT_CONTROL', ownerConnected: true, userReason: null, actionRequired: null,
  ownerName: 'claude-code 8', statusText: '', error: null,
};

test('the Dock shows the correct lines and controls as authority changes', () => {
  const cases = [
    [{}, 'Claude Code', 'Browsing the web', ['Take over', 'Pause', 'Stop', 'Side panel'], true],
    [{ statusText: 'Checking the cart' }, 'Claude Code', 'Checking the cart', ['Take over', 'Pause', 'Stop', 'Side panel'], true],
    [{ control: 'AGENT_PAUSED' }, 'Claude Code', 'Paused', ['Resume', 'Stop', 'Side panel'], true],
    [{ control: 'USER_CONTROL', userReason: 'handoff', actionRequired: 'Sign in' },
      'Your turn', 'Sign in', ['Give back', 'Side panel'], false],
    [{ control: 'USER_CONTROL', userReason: 'handoff', ownerConnected: false },
      'Your turn', 'Claude Code needs your help', ['Side panel'], false],
    [{ control: 'USER_CONTROL', userReason: 'takeover' }, 'You’re in control', 'Claude Code is waiting', ['Give back'], false],
    [{ control: 'USER_CONTROL', userReason: 'takeover', ownerConnected: false },
      'You’re in control', 'Claude Code disconnected', [], false],
    [{ control: 'USER_CONTROL', userReason: 'agent-disconnected', ownerConnected: false },
      'You’re in control', 'Claude Code disconnected', [], true],
    [{ control: 'USER_CONTROL', userReason: 'released', ownerName: null, ownerConnected: false },
      'You’re in control', 'No Agent assigned', [], true],
    [{ control: 'STOPPED', ownerName: null, ownerConnected: false }, 'Agent stopped', 'You have the page back', [], true],
    [{ error: 'Could not load the cart' }, 'Task failed', 'Could not load the cart', ['Dismiss'], false],
  ] as const;
  for (const [changes, line1, line2, buttons, canTuck] of cases) {
    const view = dockView({ ...driving, ...changes });
    assert.deepEqual([view.line1, view.line2, view.buttons, view.canTuck], [line1, line2, buttons, canTuck]);
  }
});

test('agent labels use neutral marks and remove numeric suffixes from other names', () => {
  for (const [name, label, mark] of [
    ['Claude Code 1', 'Claude Code', 'C'],
    ['CLAUDE', 'Claude', 'C'],
    ['codex CLI', 'Codex', 'Cx'],
    ['OpenAI client', 'Codex', 'Cx'],
    ['gpt client', 'Codex', 'Cx'],
    ['gemini-cli', 'Gemini', 'G'],
    ['my assistant 12', 'My Assistant', '✦'],
    [null, 'Agent', '✦'],
  ] as const) {
    assert.deepEqual(agentLabel(name), { label, mark });
  }
});

test('Dock position preferences stay within the viewport and tuck to horizontal edges', () => {
  assert.equal(validDockPosition({ x: 0, y: 1, tucked: 'left' }), true);
  assert.equal(validDockPosition({ x: 1, y: 0.5, tucked: null }), true);
  for (const invalid of [null, {}, { x: -1, y: 0, tucked: 'left' }, { x: 0, y: 2, tucked: 'right' },
    { x: NaN, y: 0, tucked: null }, { x: 1, y: 1, tucked: 'top' }]) {
    assert.equal(validDockPosition(invalid), false);
  }
});

test('the toolbar takes over and the hotkey gives control back to the Owner', async (t) => {
  const { registerPersonControls } = await import('../../extension/src/background/person-controls.ts');
  const { initialControl, transition } = await import('../../shared/control.ts');
  type Registry = Parameters<typeof registerPersonControls>[0];
  let toolbar!: (tab: { id: number }) => void;
  let shortcut!: (command: string, tab: { id: number }) => void;
  let overviewUrl: string | undefined;
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    runtime: { onConnect: { addListener() {} }, getURL: (path: string) => `chrome-extension://test/${path}` },
    action: { onClicked: { addListener(listener: typeof toolbar) { toolbar = listener; } } },
    commands: { onCommand: { addListener(listener: typeof shortcut) { shortcut = listener; } } },
    windows: { create: async ({ url }: { url: string }) => { overviewUrl = url; } },
  } as unknown as typeof chrome;
  const space = { summary: initialControl('owner') };
  const registry = {
    byTab: (tabId: number) => tabId === 1 ? { space } : undefined,
    owner: () => ({ agentKey: 'owner' }),
    personControl: (_space: typeof space, event: Parameters<typeof transition>[1]) => {
      space.summary = transition(space.summary, event);
    },
  } as unknown as Registry;
  const recovered = Promise.resolve();
  registerPersonControls(registry, recovered);

  toolbar({ id: 1 });
  await recovered;
  assert.equal(space.summary.userReason, 'takeover');
  assert.equal(overviewUrl, 'chrome-extension://test/panel.html');

  shortcut('toggle-control', { id: 1 });
  await recovered;
  assert.deepEqual(space.summary, initialControl('owner'));

  shortcut('toggle-control', { id: 2 });
  await recovered;
  assert.equal(space.summary.control, 'AGENT_CONTROL');
  shortcut('toggle-control', { id: 1 });
  await recovered;
  assert.equal(space.summary.userReason, 'takeover');
});

test('Dock position maps normalized preferences to visible pixel positions', () => {
  // @ts-ignore This export is added by a later ticket.
  const { clampDockPosition } = dock;
  if (typeof clampDockPosition !== 'function') missingFeature('clampDockPosition');
  const viewport = { width: 400, height: 240 };
  const size = { width: 160, height: 60 };
  assert.deepEqual(clampDockPosition({ x: 0.5, y: 0.5, tucked: null }, viewport, size), { x: 120, y: 90 });
  assert.deepEqual(clampDockPosition({ x: 1, y: 1, tucked: 'right' }, viewport, size), { x: 240, y: 180 });
  assert.deepEqual(clampDockPosition({ x: -0.5, y: 1.5, tucked: null }, viewport, size), { x: 0, y: 180 });
  assert.deepEqual(clampDockPosition({ x: 1, y: 1, tucked: null }, { width: 100, height: 40 }, size), { x: 0, y: 0 });
});

test('Dock tucking respects the saved side and the current control state', () => {
  // @ts-ignore This export is added by a later ticket.
  const { tuckFor } = dock;
  if (typeof tuckFor !== 'function') missingFeature('tuckFor');
  for (const [x, tucked] of [[0, 'left'], [1, 'right'], [0.5, null]] as const) {
    const position = { x, y: 0.5, tucked };
    assert.equal(tuckFor(position, true), tucked);
    assert.equal(tuckFor(position, false), null);
  }
});
