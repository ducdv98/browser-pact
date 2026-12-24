import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

let keyboard: ReturnType<typeof plugIn> | undefined;

function plugIn() {
  const script = fileURLToPath(new URL(process.env.E2E_OZONE_PLATFORM === 'x11' ? './x11-keyboard.py' : './wayland-keyboard.py', import.meta.url));
  const child = spawn('/usr/bin/python3', [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  // The keyboard goes away with the test process and never keeps it running.
  child.unref();
  (child.stdin as Socket).unref();
  (child.stdout as Socket).unref();
  return child;
}

const LEFT_ALT = 56, LEFT_SHIFT = 42, TAB = 15, A = 30;

/** Real input for the compositor, which mutter requires before an app may move the focus. */
export const tapWaylandKey = () => press(LEFT_SHIFT);
/** Mutter's own shortcut to the least recently used window; it works even when no window has the focus. */
export const switchWaylandWindow = () => press(LEFT_ALT, LEFT_SHIFT, TAB);

/** One letter for the window with the focus, on X11 too. */
export const typeLetter = () => press(A);

const press = (...keys: number[]) => send(keys.join(' '));

/**
 * Moves the real mouse of an X11 display. It starts in the middle of the screen, over the page, and the X server reports
 * it again when a window comes to the front, also in the middle of a click that a test makes through Chrome. Other
 * displays of the tests have no mouse of their own.
 */
export async function moveRealMouse(x: number, y: number) {
  if (process.env.E2E_OZONE_PLATFORM === 'x11') await send(`mouse ${Math.round(x)} ${Math.round(y)}`);
}

async function send(line: string) {
  keyboard ??= plugIn();
  // On a busy machine mutter can stand still for many seconds.
  const signal = AbortSignal.timeout(25_000);
  const done = once(keyboard.stdout, 'data', { signal });
  keyboard.stdin.write(`${line}\n`);
  await done;
}
