import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockColors, overlayStyles } from '../../extension/src/dock-style.ts';

type Colour = readonly [number, number, number, number];

function parse(colour: string): Colour {
  const hex = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(colour);
  assert.ok(hex, colour);
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex[1].slice(at, at + 2), 16));
  return [r, g, b, hex[2] ? parseInt(hex[2], 16) / 255 : 1];
}

const over = (top: Colour, below: Colour): Colour =>
  [...[0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3])), 1] as unknown as Colour;

const luminance = (colour: Colour) => colour.slice(0, 3).map((part) => part / 255)
  .map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
  .reduce((sum, part, i) => sum + part * [0.2126, 0.7152, 0.0722][i], 0);

function contrast(a: Colour, b: Colour) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test('the Dock text can be read over any page behind it', () => {
  for (const theme of ['light', 'dark'] as const) {
    const colour = (name: keyof typeof dockColors) => parse(dockColors[name][theme === 'light' ? 0 : 1]);
    // Blurred page content lies between black and white.
    for (const page of ['#000000', '#ffffff']) {
      const panel = over(colour('fill'), parse(page));
      const control = over(colour('control'), panel);
      const pairs = {
        ink: [colour('ink'), panel], quiet: [colour('quiet'), panel], recording: [colour('danger'), panel],
        button: [colour('ink'), control], stop: [colour('danger'), control], main: [colour('onInk'), colour('ink')],
        hovered: [colour('ink'), over(colour('hover'), panel)], hoveredStop: [colour('danger'), over(colour('hover'), panel)],
      } as const;
      for (const [name, [text, behind]] of Object.entries(pairs)) {
        const ratio = contrast(text, behind);
        assert.ok(ratio >= 4.5, `${name}, ${theme}, over ${page}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test('the Dock is solid where transparency is not wanted', () => {
  assert.match(overlayStyles, /prefers-reduced-transparency: reduce\)[^{]*\{[^@]*--control: var\(--solid\); --hover: var\(--solid\); background: var\(--solid\); backdrop-filter: none/);
  assert.match(overlayStyles, /forced-colors: active\)[^{]*\{[^@]*backdrop-filter: none/);
});
