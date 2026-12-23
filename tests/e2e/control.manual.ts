import { setTimeout as delay } from 'node:timers/promises';
import { openPage } from './g2-tools.ts';
import { focusWindow, openOverview, overviewUrl, windows } from './g3-tools.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';
import { letAgentDrive, letPersonDrive, openNotes, placeWindow, showOverview } from './manual-tools.ts';
import { dockOn } from './person.ts';

const story = 'The parcel for the garden shop leaves at nine. It holds two trowels, a watering can and a pair of shears. '
  + 'The driver rings the bell at the side door and waits for a signature. Please keep the box dry.';
const reason = 'Enter the code from the text message';
const inControl = {
  AGENT_CONTROL: 'the Agent', AGENT_PAUSED: 'the Agent, paused', USER_CONTROL: 'you', STOPPED: 'you, the task has ended',
};

export default {
  item: 'manual-control',
  title: 'Control with a real mouse and keyboard',
  points: {
    'Your input while the Agent drives': 'The Agent is writing in the left field. Click in the right field, type a few words, and click '
      + 'Count a parcel. Nothing of it reaches the page: the right field stays empty and Parcels stays 0. '
      + 'The Agent’s text goes on without a wrong letter.',
    'Take over while the Agent types': 'Click Take over in the Dock, once, while letters appear. The typing stops at once, in the middle of the text. '
      + 'The red glow and the arrow go away, and the Dock says You’re in control.',
    'The page is yours after Take over': 'You still have control. Click in the right field, type a sentence, and click Count a parcel three times. '
      + 'Every letter appears as you type it and Parcels goes up by one for each click. The Agent does nothing.',
    'Give back': 'Click Give back in the Dock, once. The red glow comes back, the Dock shows Take over again, and the Agent '
      + 'starts its text again within about two seconds.',
    'Pause and Resume': 'Click Pause in the Dock, once, while letters appear. The typing stands still, the glow turns amber and the Dock says Paused. '
      + 'Wait a few seconds and click Resume. The typing goes on where it stopped, with no letter lost or doubled, and does not start again from the beginning.',
    'Take over and give back by hotkey': 'Do not use the mouse. Press Alt+Shift+E (Option+Shift+E on macOS) while letters appear: the typing stops '
      + 'and the Dock says You’re in control. Press it again: the Agent writes again. The hotkey leaves no letter of its own in a field.',
    'Hotkey for the Overview': 'Press Alt+Shift+S (Option+Shift+S on macOS) in the window of the Space. The Overview comes to the front, and the Agent keeps driving. '
      + 'Click the picture on the card of Parcel desk: the window of the Space comes back.',
    'Hotkey for the side panel': 'Press Alt+Shift+R (Option+Shift+R on macOS) in the window of the Space. The side panel opens beside the page '
      + 'and shows the name Parcel desk, and the Agent keeps driving.',
    'Your window over the Space': 'Your own window now covers the whole Space, and the Agent works below it. Type in your window for about 15 seconds. '
      + 'Every letter lands in your window. It stays in front and keeps the focus, and nothing flashes or jumps. '
      + 'This terminal says that your window covers the whole Space (if not, move it until it does), and the number of texts that the Agent finished below it goes up.',
    'Take over a Space that was covered': 'Move your own window away by its title bar. The Space below is not frozen: the Agent’s text is there and grows. '
      + 'Click Take over, once. The typing stops at once.',
    'Turn on Notify me': 'The Overview is in front. Click Notify me at the top. Chrome asks whether the extension may show notifications. '
      + 'Allow it, and also allow notifications from Chrome if your system asks. The switch is then on. On macOS also look in System Settings, '
      + 'Notifications: Google Chrome must be allowed to notify, and no Focus may be on.',
    'Notification of a hand-off': 'Come back to this terminal and wait. About 8 seconds after this text the Agent hands off, and one notification appears. '
      + `It says Hand-off and ${reason}, and names neither the Space (Parcel desk) nor the page (Delivery desk). `
      + 'Click it: the window of the Space comes to the front. If it was gone too soon, look in the Notification Center. To see it again, click Give back and come back to this terminal.',
    'Hand-off on the page': `The Dock says Your turn and ${reason}. There is no glow and the Agent does not type. `
      + 'Type in the right field and click Count a parcel: both work. Click Give back, once: the Agent writes again.',
    Stop: 'Click Stop in the Dock, once, while letters appear. The typing stops at once, the glow and the arrow go away, and the Dock says '
      + 'Agent stopped. The page is yours: you can type in the right field.',
  },
  async run(operator) {
    operator.print('Put this terminal where the browser windows do not cover it. Use your own mouse and keyboard for every step.');
    await withManualHarness(operator, {}, async (harness) => {
      const overview = await openOverview(harness);
      const space = await openPage(harness, 'Parcel desk', `${harness.urls.main}/control.html`);
      const { page, tabId, spaceId, windowId, readSpace } = space;

      // The Agent writes its text again and again, for as long as it may.
      let writing: Promise<void> | undefined;
      let answer = 'none yet';
      let finished = 0;
      let brokenOff = 0;
      async function write() {
        const reply = await harness.agents[0].callTool({
          name: 'browser_type', arguments: { tabId, target: '#note', text: story, clear: true, slowly: true },
        }, undefined, { timeout: 600_000 });
        const [text] = reply.content as { text?: string }[];
        answer = reply.isError ? text?.text?.split(':')[0] ?? 'an error' : 'done';
        if (reply.isError) brokenOff++;
        else finished++;
      }
      const agentWrites = async (answered: AbortSignal) => {
        while (!answered.aborted) {
          if (!writing && (await readSpace())?.control === 'AGENT_CONTROL' && !answered.aborted) {
            // The Agent goes on into the next point, and the run may end while it writes.
            writing = write().catch((error: Error) => { answer = error.message; }).finally(() => { writing = undefined; });
          }
          await delay(300, undefined, { signal: answered }).catch(() => undefined);
        }
      };

      const control = async () => {
        const state = await readSpace();
        return `in control: ${state ? inControl[state.control] : 'nobody, the Space is closed'}`;
      };
      const withAnswer = async () => `${await control()}; last answer to the Agent: ${answer}`;
      const received = () => page.evaluate<{ keys: number; clicks: number }>('received');
      const receivedFromNow = async () => {
        const before = await received();
        return async () => {
          const now = await received();
          return `${await control()}; from you the page got keys: ${now.keys - before.keys}, clicks: ${now.clicks - before.clicks}`;
        };
      };
      const withText = async () => {
        const text = await page.evaluate<string>("document.querySelector('#note').value");
        return `${await control()}; the Agent’s text has ${story.startsWith(text) ? 'no wrong letter' : 'A WRONG LETTER'}`;
      };
      const withBreaks = async () => `${await withText()}; times its typing was broken off: ${brokenOff}`;
      const agentDrives = () => letAgentDrive(harness, space);
      const panels = async () => {
        const { targetInfos } = await harness.browser.send<{ targetInfos: { targetId: string; url: string }[] }>('Target.getTargets');
        return targetInfos.filter(({ url }) => url === `chrome-extension://${harness.extensionId}/panel.html`);
      };
      // It fails when the Person has just taken over; the state on the terminal shows that.
      const handOff = () => harness.callTool(0, 'space_handoff', { spaceId, reason });

      await placeWindow(harness, windowId, { left: 120, top: 110, width: 1000, height: 600 });
      await agentDrives();
      await dockOn(page).button('Take over');
      await operator.check('Your input while the Agent drives', agentWrites, await receivedFromNow());
      await agentDrives();
      await operator.check('Take over while the Agent types', agentWrites, withAnswer);
      await letPersonDrive(harness, space);
      await operator.check('The page is yours after Take over', agentWrites, await receivedFromNow());
      await letPersonDrive(harness, space);
      await operator.check('Give back', agentWrites, control);
      await agentDrives();
      brokenOff = 0;
      await operator.check('Pause and Resume', agentWrites, withBreaks);
      await agentDrives();
      await operator.check('Take over and give back by hotkey', agentWrites, withText);
      await agentDrives();
      const key = async (name: string) => {
        const commands = await overview.evaluate<chrome.commands.Command[]>('chrome.commands.getAll()');
        return `Chrome’s key for it: ${commands.find((command) => command.name === name)?.shortcut || 'NONE'}`;
      };
      await operator.check('Hotkey for the Overview', agentWrites, async () => {
        const front = (await windows(harness)).find(({ focused }) => focused);
        const name = !front ? 'no window of this browser' : front.id === windowId ? 'the Space'
          : front.tabs?.some(({ active, url }) => active && url === overviewUrl(harness)) ? 'the Overview' : 'another window';
        return `${await control()}; in front: ${name}; ${await key('open-overview')}`;
      });
      await agentDrives();
      const known = new Set((await panels()).map(({ targetId }) => targetId));
      await operator.check('Hotkey for the side panel', agentWrites, async () => {
        const open = (await panels()).some(({ targetId }) => !known.has(targetId));
        return `${await control()}; side panel: ${open ? 'open' : 'closed'}; ${await key('open-panel')}`;
      });

      await agentDrives();
      const notes = await openNotes(harness, { left: 70, top: 60, width: 1100, height: 700 });
      finished = 0;
      await operator.check('Your window over the Space', agentWrites, async () => {
        const [above, below] = await Promise.all([harness.person.window(notes.windowId), harness.person.window(windowId)]);
        return `your window is in front: ${above.focused ? 'yes' : 'no'}; it covers the whole Space: ${covers(above, below) ? 'yes' : 'no'}; `
          + `texts the Agent finished below it: ${finished}`;
      });
      if ((await readSpace())?.control !== 'AGENT_CONTROL') {
        await agentDrives();
        await focusWindow(harness, notes.windowId);
      }
      await operator.check('Take over a Space that was covered', agentWrites, withAnswer);

      await agentDrives();
      const enabled = () => overview.evaluate<string>("document.querySelector('[data-testid=\"notify-me\"]')?.getAttribute('aria-checked')");
      await showOverview(harness, overview);
      await operator.check('Turn on Notify me', undefined, async () => {
        const allowed = await overview.evaluate<boolean>("chrome.permissions.contains({ permissions: ['notifications'] })");
        return `Notify me is ${await enabled() === 'true' ? 'on' : 'off'}; the extension ${allowed ? 'may' : 'may not'} show notifications`;
      });
      await operator.check('Notification of a hand-off', async (answered) => {
        await delay(8_000, undefined, { signal: answered }).catch(() => undefined);
        if (!answered.aborted && (await readSpace())?.control === 'AGENT_CONTROL') await handOff();
      }, control);
      // The Person can take over at any moment, also just before the Hand-off.
      for (let attempt = 0; attempt < 3 && (await readSpace())?.userReason !== 'handoff'; attempt++) {
        await agentDrives();
        await handOff();
      }
      await focusWindow(harness, windowId);
      await operator.check('Hand-off on the page', agentWrites, await receivedFromNow());
      await agentDrives();
      await operator.check('Stop', agentWrites, withAnswer);
    });
  },
} satisfies ManualScript;

function covers(above: chrome.windows.Window, below: chrome.windows.Window) {
  const box = ({ left = 0, top = 0, width = 0, height = 0 }: chrome.windows.Window) => ({ left, top, right: left + width, bottom: top + height });
  const [a, b] = [box(above), box(below)];
  return a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom;
}
