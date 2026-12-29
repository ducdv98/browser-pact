import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockView, withPanelKey } from '../../extension/src/dock.ts';
import { leftToBrowser } from '../../extension/src/shortcut.ts';

const state = {
  control: 'AGENT_CONTROL', ownerConnected: true, userReason: null, actionRequired: null,
  ownerName: 'Claude Code', statusText: '', error: null,
} as const;

test('A Dock that cannot open the side panel names its shortcut instead of the button', () => {
  const view = withPanelKey(dockView(state), 'Ctrl+Alt+Y');
  assert.deepEqual(view.buttons, ['Take over', 'Pause', 'Stop']);
  assert.equal(view.hint, 'Side panel: Ctrl+Alt+Y');
  // A shortcut that the Person has taken away leaves nothing to name.
  assert.deepEqual(withPanelKey(dockView(state), undefined), { ...dockView(state), buttons: ['Take over', 'Pause', 'Stop'] });
});

test('A panel shortcut that a page access key would act on is not left to Firefox', () => {
  const key = (held: Partial<KeyboardEvent>) => ({ altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, ...held }) as KeyboardEvent;
  assert.equal(leftToBrowser(key({ ctrlKey: true, altKey: true })), true);
  assert.equal(leftToBrowser(key({ ctrlKey: true, shiftKey: true })), true);
  assert.equal(leftToBrowser(key({ altKey: true, shiftKey: true })), false);
});
