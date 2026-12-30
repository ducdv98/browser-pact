import { execFileSync } from 'node:child_process';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import type { firefoxPerson } from './person.ts';

const TITLE = 'Spaces · browser-pact';

const xprop = (...args: string[]) => execFileSync('xprop', args, { encoding: 'utf8' });

function overviewWindow() {
  const ids = xprop('-root', '_NET_CLIENT_LIST').match(/0x[0-9a-f]+/g) ?? [];
  return ids.find((id) => xprop('-id', id, '_NET_WM_NAME').includes(TITLE));
}

/** The Person opens the Overview by its shortcut and uses it with the keyboard. */
export async function openOverview(t: TestContext, person: ReturnType<typeof firefoxPerson>) {
  await delay(500);
  await person.press('Alt_L', 'Shift_L', 'o');
  const id = await until(async () => overviewWindow(), 'the Overview to open', t.signal);
  // Openbox does not always put it in front; the Person's window switcher does.
  if (BigInt(xprop('-root', '_NET_ACTIVE_WINDOW').match(/0x[0-9a-f]+/)![0]) !== BigInt(id)) await person.press('Alt_L', 'Tab');
  await delay(1_000);
  return {
    /** Presses Tab so many times from the head of the Overview, then Return. */
    async use(tabs: number) {
      await person.click({ x: 640, y: 130 });
      await delay(300);
      for (let tab = 0; tab < tabs; tab++) await person.press('Tab');
      await person.press('Return');
      await delay(500);
    },
    /** Presses Shift+Tab so many times from the foot of the Overview, then Return. */
    async useFromEnd(tabs: number) {
      await person.click({ x: 640, y: 700 });
      await delay(300);
      for (let tab = 0; tab < tabs; tab++) await person.press('Shift_L', 'Tab');
      await person.press('Return');
      await delay(500);
    },
  };
}
