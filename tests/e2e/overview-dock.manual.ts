import { createSpace, toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { clickAt, focusWindow, hook, openOverview, overviewUrl, windows } from './g3-tools.ts';
import type { PersonPage } from './g3-tools.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';
import { dockOn } from './person.ts';

const setTheme = (page: PersonPage, theme: 'light' | 'dark') => page.command('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-color-scheme', value: theme }],
});

export default {
  item: 'manual-overview-dock',
  title: 'Overview and Dock',
  points: {
    'Overview, light theme': 'Four cards: Agent driving, Needs you, Paused and Failed. Each has a picture of its page, a name, a state, '
      + 'an address and its buttons; scroll down for the fourth. No text or button overlaps or is cut off (the pictures may be cropped), and all text is easy to read.',
    'Overview, dark theme': 'The same page in dark colours. Nothing stays light by mistake, except the pictures of light pages.',
    'Overview focus by keyboard': 'Do not use the mouse. Press Tab and Shift+Tab. The focus goes through the filters, the cards and New Space '
      + 'in the order they are read, always with a clear ring around the control that has it.',
    'Overview actions by keyboard': 'Do not use the mouse. Enter on a card opens the window of its Space. Alt+Shift+S (Option+Shift+S on macOS) '
      + 'brings the Overview back. N opens a new Space with the focus in its window.',
    'Card menu by keyboard': 'Do not use the mouse. Enter on a ⋯ button opens the menu, and Tab goes through its items. Rename opens a dialog '
      + 'with the name selected: Escape closes it without a change, and Enter in the field saves the name.',
    'Dock by keyboard': 'The Agent is driving. Do not use the mouse. Tab goes into the Dock and through Take over, Pause, Stop and Side panel, '
      + 'with a clear ring; one more Tab leaves it. Enter on Pause and then on Resume works, and so do Take over and Give back.',
    'Dock, light theme': 'The Dock is light with dark text, a thin border and a soft shadow. The agent name, the status and all buttons are easy to read.',
    'Dock, dark theme': 'The page and the Dock are dark. The text, the border and the buttons are easy to see.',
    'Drag the Dock': 'Drag the dots on the left side of the Dock. The Dock follows the mouse without a jump, stays where you let go, '
      + 'and never leaves the page.',
    'Tuck the Dock': 'Drag the Dock against the left edge, then the right edge. It becomes a small Controls tab at that edge. '
      + 'A click on the tab brings the Dock back. Enter does too: press Tab until the Controls tab has a focus ring, if it has none yet.',
    'Dock during a hand-off': 'The Dock says Your turn and Review the order. Dragged against an edge it stays whole, with Give back in reach.',
  },
  async run(operator) {
    await withManualHarness(operator, {}, async (harness) => {
      const overview = await openOverview(harness);
      const url = `${harness.urls.main}/visuals.html`;
      const { page, windowId, spaceId, readSpace } = await openPage(harness, 'Garden order', url);
      const review = await createSpace(harness, 0, 'Checkout review', `${harness.urls.main}/input.html`);
      const paused = await createSpace(harness, 0, 'Price comparison', `${harness.urls.main}/waits.html`);
      const failed = await createSpace(harness, 0, 'Stock check', `${harness.urls.main}/no-webgl.html`);
      const status = async (tool: string, id: number, args: object) => {
        toolResult(await harness.callTool(0, tool, { spaceId: id, ...args }));
      };
      await status('space_status', spaceId, { text: 'Comparing three tools' });
      await status('space_handoff', review.spaceId, { reason: 'Review the order' });
      await status('space_mark_error', failed.spaceId, { message: 'The shop shows no stock' });
      await dockOn(await harness.person.connectTab(paused.tabId)).click('Pause');

      const showOverview = async () => {
        const window = (await windows(harness)).find(({ tabs }) => tabs?.some((tab) => tab.url === overviewUrl(harness)));
        if (window?.id === undefined) throw new Error('The Overview is closed');
        await overview.command('Page.bringToFront');
        await focusWindow(harness, window.id);
      };
      await setTheme(overview, 'light');
      await showOverview();
      // The Person judges a picture that never comes.
      await waitFor(() => overview.evaluate<number>(`[...document.querySelectorAll(${JSON.stringify(hook('space-preview'))})]
        .filter((image) => image.checkVisibility()).length`), (count) => count === 4, 'Every card should show its page')
        .catch(() => undefined);
      await operator.check('Overview, light theme');
      await setTheme(overview, 'dark');
      await operator.check('Overview, dark theme');
      await showOverview();
      await operator.check('Overview focus by keyboard');
      await showOverview();
      await operator.check('Overview actions by keyboard');
      await showOverview();
      await operator.check('Card menu by keyboard');

      // The Person may have left the Space paused, taken over or stopped, or the Dock tucked. The card works in every case.
      const agentDrives = async () => {
        const part = (name: string) => `${hook('space-card')}[data-space-id="${spaceId}"] ${hook(name)}`;
        await clickAt(overview, hook('filter-all'));
        const space = await readSpace();
        if (space?.control === 'AGENT_PAUSED' || space?.userReason === 'takeover') await clickAt(overview, part('space-primary'));
        else if (space?.control !== 'AGENT_CONTROL') await status('space_claim', spaceId, {});
        await waitFor(readSpace, (value) => value?.control === 'AGENT_CONTROL', 'The Agent should drive');
      };
      await agentDrives();
      await setTheme(page, 'light');
      await focusWindow(harness, windowId);
      await operator.check('Dock by keyboard');
      await agentDrives();
      await focusWindow(harness, windowId);
      await operator.check('Dock, light theme');
      await setTheme(page, 'dark');
      await operator.check('Dock, dark theme');
      await focusWindow(harness, windowId);
      await operator.check('Drag the Dock');
      await operator.check('Tuck the Dock');
      await agentDrives();
      await status('space_handoff', spaceId, { reason: 'Review the order' });
      await focusWindow(harness, windowId);
      await dockOn(page).button('Give back');
      await operator.check('Dock during a hand-off');
    });
  },
} satisfies ManualScript;
