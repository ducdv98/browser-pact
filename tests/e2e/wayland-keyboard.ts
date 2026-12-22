import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

let keyboard: ReturnType<typeof plugIn> | undefined;

function plugIn() {
  const script = fileURLToPath(new URL('./wayland-keyboard.py', import.meta.url));
  const child = spawn('/usr/bin/python3', [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  // The keyboard goes away with the test process and never keeps it running.
  child.unref();
  (child.stdin as Socket).unref();
  (child.stdout as Socket).unref();
  return child;
}

/** Real input for the compositor, which mutter requires before an app may move the focus. */
export async function tapWaylandKey() {
  keyboard ??= plugIn();
  const signal = AbortSignal.timeout(10_000);
  const tapped = once(keyboard.stdout, 'data', { signal });
  keyboard.stdin.write('\n');
  await tapped;
}
