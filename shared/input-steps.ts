/** The input of the tools as the extension takes it, the same for every browser. */
import type { InputStep } from './protocol.ts';
import type { Point } from './drag-paths.ts';
import { isPointerMove } from './input-deadline.ts';

const MODIFIERS: Record<string, { bit: number; code: string; vk: number; key: string }> = {
  Alt: { bit: 1, code: 'AltLeft', vk: 18, key: 'Alt' },
  Control: { bit: 2, code: 'ControlLeft', vk: 17, key: 'Control' },
  Meta: { bit: 4, code: 'MetaLeft', vk: 91, key: 'Meta' },
  Shift: { bit: 8, code: 'ShiftLeft', vk: 16, key: 'Shift' },
};

const NAMED: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' }, Tab: { code: 'Tab', vk: 9 }, Backspace: { code: 'Backspace', vk: 8 },
  Escape: { code: 'Escape', vk: 27 }, Delete: { code: 'Delete', vk: 46 }, Insert: { code: 'Insert', vk: 45 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 }, ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 }, ArrowDown: { code: 'ArrowDown', vk: 40 },
  Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 }, PageUp: { code: 'PageUp', vk: 33 }, PageDown: { code: 'PageDown', vk: 34 },
  Space: { code: 'Space', vk: 32, text: ' ' }, ' ': { code: 'Space', vk: 32, text: ' ' },
};
for (let i = 1; i <= 12; i += 1) NAMED[`F${i}`] = { code: `F${i}`, vk: 111 + i };

export function keyDescriptor(name: string) {
  const named = NAMED[name];
  if (named) return { key: name === 'Space' ? ' ' : name, code: named.code, vk: named.vk, text: named.text };
  if (Array.from(name).length === 1) {
    const upper = name.toUpperCase();
    if (/[a-z]/i.test(name)) return { key: name, code: `Key${upper}`, vk: upper.charCodeAt(0), text: name };
    if (/[0-9]/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name };
    return { key: name, code: '', vk: name.charCodeAt(0), text: name };
  }
  return undefined;
}

/** Steps for one chord such as `ControlOrMeta+Shift+a`, in Playwright syntax. */
export function chordSteps(chord: string, platform: string, delayMs = 0): InputStep[] {
  const parts = chord.split('+').filter((part, index, all) => part !== '' || index === all.length - 1);
  const keyName = chord.endsWith('++') ? '+' : parts.pop()!;
  if (!keyName) throw new Error(`Invalid key chord ${chord}`);
  const modifiers = parts.map((part) => {
    const name = part === 'ControlOrMeta' ? (platform === 'darwin' ? 'Meta' : 'Control') : part;
    const modifier = MODIFIERS[name];
    if (!modifier) throw new Error(`Unknown modifier ${part}`);
    return modifier;
  });
  const main = MODIFIERS[keyName] ? undefined : keyDescriptor(keyName);
  const modifierKey = MODIFIERS[keyName];
  if (!main && !modifierKey) throw new Error(`Unknown key ${keyName}`);
  const steps: InputStep[] = [];
  let mask = 0;
  for (const modifier of modifiers) {
    mask |= modifier.bit;
    steps.push({ method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: modifier.key, code: modifier.code, windowsVirtualKeyCode: modifier.vk, modifiers: mask } });
  }
  const target = main ?? { key: modifierKey.key, code: modifierKey.code, vk: modifierKey.vk, text: undefined };
  const typed = main?.text !== undefined && (mask & ~8) === 0;
  const commands = (mask & 6) && /^[a]$/i.test(keyName) ? ['selectAll'] : undefined;
  steps.push({
    method: 'Input.dispatchKeyEvent', delayMs,
    params: {
      type: typed ? 'keyDown' : 'rawKeyDown', key: target.key, code: target.code, windowsVirtualKeyCode: target.vk, modifiers: mask,
      ...(typed ? { text: target.text! } : {}), ...(commands ? { commands } : {}),
    },
  });
  steps.push({ method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: target.key, code: target.code, windowsVirtualKeyCode: target.vk, modifiers: mask } });
  for (const modifier of [...modifiers].reverse()) {
    mask &= ~modifier.bit;
    steps.push({ method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: modifier.key, code: modifier.code, windowsVirtualKeyCode: modifier.vk, modifiers: mask } });
  }
  return steps;
}

const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

export function clickSteps(point: { x: number; y: number }, button: 'left' | 'right' | 'middle', clickCount: number, humanlike: boolean, from?: { x: number; y: number }) {
  const steps: InputStep[] = [];
  if (humanlike && from) {
    const count = 14;
    for (let i = 1; i < count; i += 1) {
      const t = i / count;
      const ease = t * t * (3 - 2 * t);
      const bend = Math.sin(Math.PI * t) * 24;
      steps.push({
        method: 'Input.dispatchMouseEvent', delayMs: 8,
        params: { type: 'mouseMoved', x: from.x + (point.x - from.x) * ease + bend, y: from.y + (point.y - from.y) * ease - bend, button: 'none', buttons: 0 },
      });
    }
  }
  steps.push({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 } });
  for (let count = 1; count <= clickCount; count += 1) {
    steps.push({
      method: 'Input.dispatchMouseEvent', delayMs: count > 1 ? 40 : undefined,
      params: { type: 'mousePressed', x: point.x, y: point.y, button, buttons: BUTTONS[button], clickCount: count },
    });
    steps.push({
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: count },
    });
  }
  return steps;
}

export const wheelStep = ({ x, y }: Point, dx: number, dy: number): InputStep =>
  ({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy, button: 'none', buttons: 0 } });
export const moveStep = ({ x, y }: Point): InputStep =>
  ({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x, y, button: 'none', buttons: 0 } });

export function pressSteps(keys: string, repeat: number, platform: string) {
  const steps: InputStep[] = [];
  for (let i = 0; i < repeat; i += 1) steps.push(...chordSteps(keys, platform));
  return steps;
}

export interface TypingSteps { text: string; clear: boolean; slowly: boolean; submit: boolean; hasTarget: boolean }

/**
 * `keystrokes`: the browser cannot insert text, so every character is a key press. A line break is then Shift+Enter,
 * marked, because a field that holds one line takes none.
 */
export function typingSteps({ text, clear, slowly, submit, hasTarget }: TypingSteps, platform: string, keystrokes = false) {
  const steps: InputStep[] = [];
  if (clear) {
    const select = chordSteps('ControlOrMeta+a', platform);
    select[0].focus = !hasTarget ? { mark: true } : { check: true };
    steps.push(...select, ...chordSteps('Backspace', platform));
  }
  const afterClear = steps.length;
  const delayMs = slowly ? 25 : undefined;
  if (keystrokes) {
    for (const char of Array.from(text.replace(/\r\n?/g, '\n'))) {
      if (char === '\n') {
        const chord = chordSteps('Shift+Enter', platform);
        for (const step of chord) step.focus = { newline: true };
        chord[0].delayMs = delayMs;
        steps.push(...chord);
      } else {
        steps.push(
          { method: 'Input.dispatchKeyEvent', delayMs, params: { type: 'keyDown', key: char, text: char } },
          { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: char } },
        );
      }
    }
  } else if (slowly) {
    for (const char of Array.from(text)) {
      const descriptor = keyDescriptor(char);
      if (!descriptor?.code && descriptor) {
        steps.push({ method: 'Input.insertText', params: { text: char } });
        continue;
      }
      if (!descriptor) { steps.push({ method: 'Input.insertText', params: { text: char } }); continue; }
      steps.push(
        { method: 'Input.dispatchKeyEvent', delayMs: 25, params: { type: 'keyDown', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk, text: descriptor.text ?? char } },
        { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk } },
      );
    }
  } else if (text) {
    steps.push({ method: 'Input.insertText', params: { text } });
  }
  if (!clear && steps.length && hasTarget) steps[0].focus = { ...steps[0].focus, check: true };
  if (submit) steps.push(...chordSteps('Enter', platform));
  if (clear && steps.length > afterClear) steps[afterClear].focus = { ...steps[afterClear].focus, check: true };
  return steps;
}

/**
 * The steps of a batch that are still to be sent after `confirmed` of them went out before a pause. Unless the next one
 * only moves the pointer, it is marked so that the focus is looked at first. `keepFocus`: it stays what else it was, such
 * as a line break, which a field of one line does not take.
 */
export function remainingSteps(steps: InputStep[], confirmed: number, keepFocus: boolean): InputStep[] {
  const [next, ...others] = steps.slice(confirmed);
  if (!confirmed || isPointerMove(next)) return [next, ...others];
  return [{ ...next, focus: { ...(keepFocus ? next.focus : undefined), resumed: true } }, ...others];
}
