import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chordSteps } from '../../mcp/keys.ts';

test('a chord presses its modifiers, the key and releases them in reverse', () => {
  const steps = chordSteps('Shift+Control+a', 'linux');
  assert.deepEqual(steps.map(({ params }) => [params.type, params.key, params.modifiers]), [
    ['rawKeyDown', 'Shift', 8], ['rawKeyDown', 'Control', 10], ['rawKeyDown', 'a', 10],
    ['keyUp', 'a', 10], ['keyUp', 'Control', 8], ['keyUp', 'Shift', 0],
  ]);
  assert.deepEqual(steps[2].params.commands, ['selectAll']);
});

test('ControlOrMeta is Meta on macOS and Control elsewhere', () => {
  assert.equal(chordSteps('ControlOrMeta+a', 'darwin')[0].params.key, 'Meta');
  assert.equal(chordSteps('ControlOrMeta+a', 'linux')[0].params.key, 'Control');
});

test('a printable key carries its text and named keys do not need it', () => {
  assert.deepEqual(chordSteps('Q', 'linux')[0].params.text, 'Q');
  assert.equal(chordSteps('Tab', 'linux')[0].params.text, undefined);
  assert.throws(() => chordSteps('Hyper+a', 'linux'), /Unknown modifier/);
});
