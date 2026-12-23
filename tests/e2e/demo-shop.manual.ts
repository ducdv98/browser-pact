import { existsSync, globSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { waitFor } from './g1-tools.ts';
import { focusWindow, hook, textAt } from './g3-tools.ts';
import { demoShop, navigate, openG4Page, stateFolder } from './g4-tools.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';
import { letAgentDrive, openNotes, placeWindow } from './manual-tools.ts';

const title = 'Checkout hangs for ZIP codes that start with 0';
const steps = ['Add the kettle to the cart', 'Open the checkout', 'Ask for the shipping cost to ZIP 01234'];

export default {
  item: 'manual-demo-shop',
  title: 'Side panel, Repro report and recording on the demo shop',
  points: {
    'Open the side panel': 'Click Side panel in the Dock of the shop window, once. A panel opens beside the page. It shows the name Shop checkout, the address '
      + 'of the page and the buttons Repro, Network, Console and Controls. All text is easy to read and nothing is cut off.',
    'The Agent reproduces the bug': 'Click Repro in the side panel. The Agent now shows the bug SHOP-44, again and again: it adds a kettle to the cart, opens the checkout, '
      + 'types the ZIP 01234 and clicks Calculate shipping. The page stays at “Calculating shipping…” and never shows a price.',
    'The report grows in the panel': `Stay in Repro. Each time the Agent starts again, the panel shows a new report with the title ${title}. `
      + 'Its three steps appear one by one, with their requests. The last step ends with POST /api/shipping, status 500, a purpose, '
      + 'and the compared value status: expected 200, actual 500. A likely cause follows, marked as a hypothesis.',
    'Network in the panel': 'The Agent rests. Click Network, then turn on Errors only. A row for POST /api/shipping with status 500 is there. Click it: '
      + 'the details show the ZIP 01234 that was sent and, further down, the answer SHIPPING_FAILED.',
    'Console in the panel': 'Click Console. It lists an error for each time the bug happened: Failed to load resource, status of 500.',
    'Copy bug report': 'Click Repro, then Copy bug report. Click the window Your own window, which looks out on the left, and paste into its text field. '
      + 'The text starts with the title of the report and has the three steps, the request and the likely cause.',
    'Save as evidence': 'Go back to the shop window and click Save as evidence in Repro, once. Within a few seconds this terminal says that a report is exported.',
    'The exported report': 'A new window shows the exported report.md and its pictures. A developer who has never seen the shop could repeat the bug from it. '
      + 'There is one picture for each step, and the last one shows “Calculating shipping…”.',
    'While the Agent records': 'The Agent now records and shows the bug once. The Dock, the dots and the red glow are hidden; the red arrow and its label stay. '
      + 'Move the mouse over the page: the Dock comes with a REC mark, and goes away about 2 seconds after the mouse rests. '
      + 'Then leave the page with the mouse, so that the Dock is not in the rest of the recording.',
    'Stop recording': 'Click Controls in the side panel. A clock counts the time of the recording. Click Stop recording, once. The clock and the button go away, '
      + 'the red glow and the Dock come back, and this terminal says that the player is saved.',
    'Play the recording': 'A new window shows the recording. Click Play below the picture; scroll down if you do not see it. The picture is sharp and shows the whole bug: the kettle, the checkout, the ZIP and the page that hangs. '
      + 'The arrow moves as it did, and the captions name the steps. Nothing of the side panel is in the picture; '
      + 'the Dock is there only while you moved the mouse over the page.',
    'Steps and controls of the player': 'Click a step in the list: the video jumps there and the requests of the step appear, with POST /api/shipping and 500 in the last one. '
      + 'Drag the slider, change Speed, and turn Skip idle time off and on. Each does what it says, and the video still plays.',
  },
  async run(operator) {
    operator.print('Put this terminal where the browser windows do not cover it. Use your own mouse and keyboard for every step.');
    await withManualHarness(operator, {}, (harness) => demoShop(harness, async (url) => {
      const tab = await openG4Page(harness, 'Shop checkout', `${url}/product/kettle`);
      const { page, windowId, report, record } = tab;
      const click = (name: string) => tab.action('click', { target: hook(name) });

      /** The request in the open step. An earlier round has the same ones, so the network log cannot tell. */
      async function requestInStep(path: string, status: number) {
        const find = async () => (await report.get()).report.steps.at(-1)?.requests
          .find((request) => new URL(request.url).pathname === path && request.status === status);
        return waitFor(find, Boolean, `The shop should answer ${path} with ${status}`);
      }
      async function showBug() {
        await navigate(tab, `${url}/product/kettle`);
        await report.start(title, { bugId: 'SHOP-44', environment: 'Demo shop', expected: 'A shipping price', actual: 'The page hangs' });
        await report.step(steps[0], { expect: 'The page says Added to cart.' });
        await delay(1_500);
        await click('add-to-cart');
        await requestInStep('/api/cart/add', 200);
        await delay(1_500);
        await report.step(steps[1], { expect: 'The page asks for a ZIP code.' });
        await navigate(tab, `${url}/checkout`);
        await delay(1_500);
        await report.step(steps[2], { expect: 'The page shows a shipping price.' });
        await tab.action('type', { target: hook('shipping-zip'), text: '01234', clear: true, slowly: true });
        await delay(500);
        await click('calculate-shipping');
        const failed = await requestInStep('/api/shipping', 500);
        await delay(1_500);
        await report.note({
          requestId: failed!.requestId, purpose: 'Calculates the shipping price',
          fields: [{ name: 'status', expected: '200', actual: '500' }],
        });
        await report.update({
          attempts: { reproduced: 1, total: 1 }, hypothesis: 'The shop drops the leading 0 of the ZIP code.',
        });
      }
      /** Whether the Agent came to the end. The Person may take over at any time, and must be able to judge a shop that fails. */
      async function agentShowsBug(answered?: AbortSignal) {
        // This brings the shop to the front, so not in every round: the Person may be typing in the terminal.
        const control = async () => (await tab.readSpace())?.control;
        if (await control() !== 'AGENT_CONTROL') await letAgentDrive(harness, tab);
        const finish = () => {
          operator.print('  The Agent finishes this round first.');
          // A paused Agent would never finish.
          void control().then((now) => now === 'AGENT_PAUSED' ? letAgentDrive(harness, tab) : undefined).catch(() => undefined);
        };
        answered?.addEventListener('abort', finish);
        try {
          await showBug();
        } catch (error) {
          operator.print(`  The Agent did not finish this round: ${error instanceof Error ? error.message : error}`);
          return false;
        } finally {
          answered?.removeEventListener('abort', finish);
        }
        // Time to read the end of the report before the next one starts.
        if (answered) await delay(6_000, undefined, { signal: answered }).catch(() => undefined);
        return true;
      }
      const shopPage = async () => {
        const status = await textAt(page, hook('shipping-status')).catch(() => null);
        return `the shop says: ${status || 'nothing about shipping'}`;
      };

      await placeWindow(harness, windowId, { left: 200, top: 60, width: 1080, height: 740 });
      const notes = await openNotes(harness, { left: 0, top: 90, width: 520, height: 600 });
      await focusWindow(harness, windowId);
      const panelUrl = `chrome-extension://${harness.extensionId}/panel.html`;
      const panels = async () => (await harness.browser.send<{ targetInfos: { url: string }[] }>('Target.getTargets'))
        .targetInfos.filter((target) => target.url === panelUrl).length;
      const closed = await panels();
      await operator.check('Open the side panel', undefined, async () => `side panel: ${await panels() > closed ? 'open' : 'closed'}`);
      await operator.check('The Agent reproduces the bug', agentShowsBug, shopPage);
      await operator.check('The report grows in the panel', agentShowsBug, async () => {
        const count = await report.get().then((draft) => draft.report.steps.length, () => 0);
        return `steps in the report: ${count}`;
      });
      operator.print('\nThe Agent shows the bug once more. Wait for the next question.');
      for (let attempt = 0; attempt < 3 && !await agentShowsBug(); attempt++);
      await focusWindow(harness, windowId);
      await operator.check('Network in the panel');
      await operator.check('Console in the panel');

      const { markdown } = await report.get();
      await operator.check('Copy bug report', undefined, async () => {
        const text = (await notes.text()).trim();
        return `your window has ${!text ? 'no text yet' : text === markdown.trim() ? 'the whole report' : 'A TEXT THAT IS NOT THE REPORT'}`;
      });

      const reports = join(stateFolder(harness), 'reports');
      const exported = () => globSync('*/report.md', { cwd: reports })[0];
      await focusWindow(harness, windowId);
      await operator.check('Save as evidence', undefined, async () => {
        const file = exported();
        return file ? `a report is exported, with pictures: ${globSync('step-*.png', { cwd: join(reports, file, '..') }).length}` : 'no exported report yet';
      });
      // The Person has judged the button. The next point needs a report in any case.
      const bundle = exported() ? join(reports, exported(), '..') : (await report.export()).dir;
      const view = join(harness.directory, 'exported-report.html');
      await writeFile(view, reportPage(await readFile(join(bundle, 'report.md'), 'utf8'),
        globSync('step-*.png', { cwd: bundle }).sort().map((name) => ({ name, url: pathToFileURL(join(bundle, name)).href }))));
      await (await harness.person.open(pathToFileURL(view).href)).command('Page.bringToFront');
      await operator.check('The exported report');

      await letAgentDrive(harness, tab);
      // The recording begins on the first page, without the steps of the last report.
      await navigate(tab, `${url}/product/kettle`);
      await report.start(title);
      const { recording } = await record.start({ maxMinutes: 15 });
      const player = join(stateFolder(harness), 'recordings', recording, 'recording.html');
      let shown = false;
      const recorded = async () => {
        const { active, frames } = await record.status();
        return active ? `recording, frames: ${frames ? 'yes' : 'none yet'}`
          : `the recording has stopped; its player is ${existsSync(player) ? 'saved' : 'NOT saved yet'}`;
      };
      await operator.check('While the Agent records', async () => { if (!shown) shown = await agentShowsBug(); }, recorded);
      await operator.check('Stop recording', undefined, recorded);
      // The button also saves the player. The Person has judged it, and the next points need a player in any case.
      const saved = (await record.status()).active ? false
        : await waitFor(async () => existsSync(player), Boolean, 'The button should save the player').catch(() => false);
      if (!saved) {
        operator.print('  Stop recording saved no player, so the script saves it now.');
        if ((await record.status()).active) await record.stop();
        await record.export(recording);
      }
      const video = await harness.person.open(pathToFileURL(player).href);
      await video.command('Page.bringToFront');
      await waitFor(() => video.evaluate<number>("document.querySelectorAll('#steps button').length"), (count) => count === steps.length,
        'The player should list the steps').catch((error) => operator.print(`  The script sees: ${error.message}`));
      let ended = false;
      await operator.check('Play the recording', undefined, async () => {
        ended ||= await video.evaluate<boolean>("(({ value, max }) => Number(value) >= Number(max))(document.querySelector('#position'))");
        return `the recording was played to its end: ${ended ? 'yes' : 'not yet'}`;
      });
      await operator.check('Steps and controls of the player');
    }));
  },
} satisfies ManualScript;

function reportPage(markdown: string, pictures: { name: string; url: string }[]) {
  const text = markdown.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Exported report</title>
<style>body { margin: 24px; font: 16px/1.5 system-ui, sans-serif; } pre { white-space: pre-wrap; overflow-wrap: anywhere; } img { width: 100%; border: 1px solid #aaa; }</style>
<h1>report.md</h1><pre>${text}</pre>${pictures.map(({ name, url }) => `<h2>${name}</h2><img src="${url}" alt="${name}">`).join('')}`;
}
