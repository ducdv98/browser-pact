import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockColors, overlayStyles } from '../../extension/src/dock-style.ts';

type Colour = readonly [number, number, number];

function parse(colour: string): Colour {
  const hex = /^#([\da-f]{6})$/i.exec(colour);
  assert.ok(hex, colour);
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex[1].slice(at, at + 2), 16));
  return [r, g, b];
}

const luminance = (colour: Colour) => colour.map((part) => part / 255)
  .map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
  .reduce((sum, part, i) => sum + part * [0.2126, 0.7152, 0.0722][i], 0);

function contrast(a: Colour, b: Colour) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test('the opaque Dock, its text, controls and focus mark have contrast in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    const colour = (name: keyof typeof dockColors) => parse(dockColors[name][theme === 'light' ? 0 : 1]);
    const canvas = colour('canvas');
    const text = colour('text');
    const error = colour('error');
    const selected = colour('selected');
    const control = colour('control');
    const pairs = {
      headingAndButton: [text, canvas, 4.5], secondary: [colour('muted'), canvas, 4.5],
      recordingAndStop: [error, canvas, 4.5], mainAndMark: [canvas, text, 4.5],
      hovered: [text, selected, 4.5], hoveredStop: [error, selected, 4.5],
      border: [control, canvas, 3], hoveredBorder: [control, selected, 3],
      focus: [colour('accent'), canvas, 3],
    } as const;
    for (const [name, [foreground, background, minimum]] of Object.entries(pairs)) {
      const ratio = contrast(foreground, background);
      assert.ok(ratio >= minimum, `${name}, ${theme}: ${ratio.toFixed(2)}`);
    }
    for (const background of ['#000000', '#808080', '#ffffff']) {
      const page = parse(background);
      const ratio = Math.max(contrast(canvas, page), contrast(control, page));
      assert.ok(ratio >= 3, `Dock, ${theme}, over ${background}: ${ratio.toFixed(2)}`);
    }
  }
});

test('the Dock and tucked tab use solid surfaces, flat controls and a teal focus mark', () => {
  assert.match(overlayStyles, /\.dock \{[^}]*color-scheme: light dark;[^}]*border: 1px solid var\(--control\);[^}]*border-radius: 6px;[^}]*background: var\(--canvas\);/);
  assert.match(overlayStyles, /\.dock\.tucked \{[^}]*\}/);
  assert.doesNotMatch(overlayStyles, /\.dock\.tucked \{[^}]*border-radius: (?!6px;)/);
  assert.match(overlayStyles, /\.mark \{[^}]*border-radius: 4px;/);
  assert.match(overlayStyles, /button \{[^}]*border: 1px solid var\(--control\);[^}]*border-radius: 6px;[^}]*background: var\(--canvas\);/);
  assert.match(overlayStyles, /button:hover \{ background: var\(--selected\); \}/);
  assert.match(overlayStyles, /button:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/);
  assert.match(overlayStyles, /button\.main \{ border-color: var\(--text\); background: var\(--text\); color: var\(--canvas\); \}/);
  assert.match(overlayStyles, /button\.stop \{ color: var\(--error\); \}/);
  assert.doesNotMatch(overlayStyles, /backdrop-filter|gradient\(|prefers-reduced-transparency/);
});

test('the Dock keeps a solid background, usable controls and visible focus in forced colours', () => {
  const forced = overlayStyles.slice(overlayStyles.indexOf('@media (forced-colors: active)'));
  assert.match(forced, /\.dock \{ background: Canvas; color: CanvasText; border-color: CanvasText; \}/);
  assert.match(forced, /button, button\.stop, button:hover \{ border-color: ButtonText; background: ButtonFace; color: ButtonText; \}/);
  assert.match(forced, /button\.main, button\.main:hover \{ forced-color-adjust: none; border-color: Highlight; background: Highlight; color: HighlightText; \}/);
  assert.match(forced, /button:focus-visible \{ outline-color: Highlight; \}/);
});
