import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesShortcut } from '../../extension/src/shortcut.ts';

const key = (key: string, held: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}, code = '') =>
  ({ key, code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held });

test('a key event matches a command shortcut only with exactly its modifiers', () => {
  const shortcuts = ['Alt+Shift+E', 'Ctrl+Shift+Comma', 'F6'];
  assert.equal(matchesShortcut(key('E', { altKey: true, shiftKey: true }), shortcuts), true);
  assert.equal(matchesShortcut(key('e', { altKey: true, shiftKey: true }), shortcuts), true);
  assert.equal(matchesShortcut(key(',', { ctrlKey: true, shiftKey: true }), shortcuts), true);
  assert.equal(matchesShortcut(key('F6'), shortcuts), true);
  assert.equal(matchesShortcut(key('e', { altKey: true }), shortcuts), false);
  assert.equal(matchesShortcut(key('e', { altKey: true, shiftKey: true, ctrlKey: true }), shortcuts), false);
  assert.equal(matchesShortcut(key('r', { altKey: true, shiftKey: true }), shortcuts), false);
  assert.equal(matchesShortcut(key('e'), shortcuts), false);
  assert.equal(matchesShortcut(key('e', { altKey: true, shiftKey: true }), []), false);
});

test('a key that the layout turns into another character still matches by its place', () => {
  const held = { altKey: true, shiftKey: true };
  assert.equal(matchesShortcut(key('!', held, 'Digit1'), ['Alt+Shift+1']), true);
  assert.equal(matchesShortcut(key('<', held, 'Comma'), ['Alt+Shift+Comma']), true);
  assert.equal(matchesShortcut(key('>', held, 'Period'), ['Alt+Shift+Period']), true);
  // A Cyrillic layout.
  assert.equal(matchesShortcut(key('Л', held, 'KeyK'), ['Alt+Shift+K']), true);
  // A Latin layout that has another letter there keeps its own letter.
  assert.equal(matchesShortcut(key('T', held, 'KeyK'), ['Alt+Shift+K']), false);
  assert.equal(matchesShortcut(key('K', held, 'KeyV'), ['Alt+Shift+K']), true);
});
