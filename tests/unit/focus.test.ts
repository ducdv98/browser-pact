import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore The shared focus checks are added by a later ticket.
import { findFocusedElement, checkTypingFocus } from '../../shared/focus.ts';

function field(id: string) {
  return { id, localName: 'input', type: 'text', isConnected: true, disabled: false, readOnly: false };
}

test('finds focused input through a frame and an open shadow root', () => {
  const input = field('editor');
  const host = { localName: 'section', shadowRoot: { activeElement: input } };
  const frame = { localName: 'iframe', contentDocument: { activeElement: host } };
  assert.equal(findFocusedElement({ activeElement: frame }), input);
});

test('requires the same connected editable element and describes new focus without its value', () => {
  const input = field('editor');
  const other = { ...field('other'), value: 'private typed text' };
  const doc = { activeElement: input };
  assert.equal(checkTypingFocus(doc, input).ok, true);
  doc.activeElement = other;
  const moved = checkTypingFocus(doc, input);
  assert.equal(moved.ok, false);
  assert.match(moved.description, /other/);
  assert.doesNotMatch(moved.description, /private typed text/);
  const replacement = { ...input };
  assert.equal(checkTypingFocus({ activeElement: replacement }, input).ok, false);
  assert.equal(checkTypingFocus({ activeElement: input }, { ...input, isConnected: false }).ok, false);
  for (const activeElement of [
    { ...input, disabled: true }, { ...input, readOnly: true }, { ...input, localName: 'button' },
  ]) assert.equal(checkTypingFocus({ activeElement }, activeElement).ok, false);
});
