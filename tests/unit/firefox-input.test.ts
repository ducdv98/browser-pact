import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FirefoxDriver } from '../../mcp/firefox/driver.ts';
import { groupInput } from '../../extension/src/background/firefox-input.ts';
import { chordSteps, clickSteps, moveStep, typingSteps, wheelStep } from '../../shared/input-steps.ts';

const inputs = (steps: Parameters<typeof groupInput>[0]) => groupInput(steps).map(({ input }) => input);

test('a whole click is one Firefox step under one permit', () => {
  const [group, ...others] = groupInput(clickSteps({ x: 4, y: 5 }, 'left', 1, false, undefined));
  assert.equal(others.length, 0);
  assert.deepEqual(group.input, { type: 'click', x: 4, y: 5, button: 0, count: 1 });
  assert.partialDeepStrictEqual(group.permit, { kind: 'mouse', press: 'click', button: 0, count: 1, x: 4, y: 5 });
  assert.deepEqual(inputs(clickSteps({ x: 4, y: 5 }, 'right', 3, false, undefined)),
    [{ type: 'click', x: 4, y: 5, button: 2, count: 3 }]);
});

test('a humanlike click moves in steps and ends in one click', () => {
  const all = inputs(clickSteps({ x: 100, y: 100 }, 'left', 1, true, { x: 0, y: 0 }));
  assert.ok(all.length > 2);
  assert.ok(all.slice(0, -1).every(({ type }) => type === 'move'));
  assert.equal(all.at(-1)!.type, 'click');
});

test('a key press with its modifiers is one step', () => {
  const [group, ...others] = groupInput(chordSteps('Control+Shift+a', 'linux'));
  assert.equal(others.length, 0);
  assert.deepEqual(group.input, {
    type: 'key',
    events: [
      { down: true, key: 'Control' }, { down: true, key: 'Shift' }, { down: true, key: 'a' },
      { down: false, key: 'a' }, { down: false, key: 'Shift' }, { down: false, key: 'Control' },
    ],
  });
  assert.equal(group.permit.keys?.length, 6);
});

test('text is one step for each character', () => {
  const steps = typingSteps({ text: 'a🙂 ', clear: false, slowly: false, submit: true, hasTarget: false }, 'linux', true);
  assert.deepEqual(inputs(steps).map((input) => input.type === 'key' && input.events.map(({ key }) => key)),
    [['a', 'a'], ['🙂', '🙂'], [' ', ' '], ['Enter', 'Enter']]);
});

test('a move and a wheel turn are one step each', () => {
  assert.deepEqual(inputs([moveStep({ x: 1, y: 2 }), wheelStep({ x: 3, y: 4 }, 0, 50)]),
    [{ type: 'move', x: 1, y: 2 }, { type: 'wheel', x: 3, y: 4, dx: 0, dy: 50 }]);
});

test('input that Firefox has no step for is refused as a whole', () => {
  assert.throws(() => groupInput([{ method: 'Input.insertText', params: { text: 'a' } }]), { code: 'UNSUPPORTED' });
  assert.throws(() => groupInput([{ method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 1, y: 1, button: 'left' } }]),
    { code: 'UNSUPPORTED' });
});

test('text and keys that Firefox would take as a special key are refused', () => {
  const driver = new FirefoxDriver({ on() {} } as never);
  const typing = (text: string) => () => driver.prepareTyping({ text, clear: false, slowly: false, submit: false, hasTarget: false });
  for (const special of ['\uE000', '\uE007', '\uF8FF']) {
    assert.throws(typing(`a${special}b`), { code: 'UNSUPPORTED' });
    assert.throws(() => driver.prepareKeyPress(special, 1), { code: 'UNSUPPORTED' });
    assert.throws(() => driver.prepareKeyPress(`Control+${special}`, 1), { code: 'UNSUPPORTED' });
  }
  typing('a\uD7FF\uF900🙂')();
});
