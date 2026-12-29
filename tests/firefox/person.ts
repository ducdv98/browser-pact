import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { within } from '../unit/broker-wire.ts';

export interface Point { x: number; y: number }

/** The Person at the keyboard and mouse: real input of the X server, which a page cannot tell from hardware. */
export function firefoxPerson(t: TestContext) {
  const child = spawn('/usr/bin/python3', [fileURLToPath(new URL('x11-person.py', import.meta.url))],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  t.after(async () => {
    child.stdin.end();
    try {
      await within(closed, 'the Person’s input process to exit');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
  });
  async function send(...commands: string[]) {
    for (const command of commands) {
      const synced = once(child.stdout, 'data');
      child.stdin.write(command + '\nsync\n');
      await within(synced, 'the Person’s input', 5_000);
      // Firefox takes the input of one device in order, but a page needs a moment between two gestures of a Person.
      await delay(15);
    }
  }
  /** Where on the screen a colour is, by every second pixel of every second row. */
  async function find([red, green, blue]: readonly number[]) {
    const found = once(child.stdout, 'data');
    child.stdin.write(`find ${red} ${green} ${blue}\n`);
    const [, count, left, top, right, bottom] = String((await within(found, 'the look at the screen', 30_000))[0]).trim().split(' ').map(Number);
    return { count, left, top, width: count ? right - left + 2 : 0, height: count ? bottom - top + 2 : 0 };
  }
  const move = ({ x, y }: Point) => send(`move ${Math.round(x)} ${Math.round(y)}`);
  return {
    find,
    move,
    /** One command of the input process, such as `down 1`. */
    send,
    async click(point: Point, button = 1) {
      await move(point);
      await send(`down ${button}`, `up ${button}`);
    },
    async drag(from: Point, to: Point) {
      await move(from);
      await send('down 1');
      for (let step = 1; step <= 8; step++) {
        await move({ x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8 });
      }
      await send('up 1');
    },
    async wheel(point: Point, notches: number) {
      await move(point);
      for (let notch = 0; notch < notches; notch++) await send('down 5', 'up 5');
    },
    /** Turns the wheel up with Ctrl held, over wherever the mouse is. */
    async zoom(notches: number) {
      await send('keydown Control_L');
      for (let notch = 0; notch < notches; notch++) await send('down 4', 'up 4');
      await send('keyup Control_L');
    },
    /** Presses the keys together, by their X names, such as `press('Alt_L', 'Shift_L', 'e')`. */
    async press(...keys: string[]) {
      await send(...keys.map((key) => `keydown ${key}`), ...[...keys].reverse().map((key) => `keyup ${key}`));
    },
    async type(text: string) {
      for (const key of text) await send(`keydown ${key}`, `keyup ${key}`);
    },
  };
}
