import { toolResult } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { focusWindow } from './g3-tools.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';
import { dockOn } from './person.ts';

export default {
  item: 'manual-overlay-visuals',
  title: 'Overlay visuals',
  points: {
    'Edge light': 'Light page, Agent driving: a soft red glow runs along all four sides of the page. '
      + 'It is even, has no hard line, and the text of the page stays easy to read.',
    'Cursor and label': 'The Agent clicks the three buttons in turn. A red arrow with a white outline glides to each button '
      + 'without a jump, and its tip ends on the button. A dark label beside it says what the Agent does.',
    'Label fades': 'The Agent rests after a click. The label fades away after about 3 seconds; the arrow stays and moves up and down a little.',
    'Dot field, light page': 'Small grey dots cover the page, faintly, and slow diagonal waves pass through them. '
      + 'Dots light up along the path of the cursor, and each click sends out a ring that pushes the dots.',
    'Paused, light page': 'The glow is amber, not red. The dots are a very faint amber. The dots and the arrow stand still. The Dock says Paused.',
    'Person in control': 'Glow, dots, arrow and label are all gone. Only the Dock remains.',
    'Dark page': 'Dark page: the red glow is on all four sides, the dots are white and faint, and the arrow, the Dock and '
      + 'the text of the label are easy to see. The Dock is dark too. The text of the page stays easy to read.',
    'Paused, dark page': 'Dark page: the glow is amber, the dots are a faint amber, and everything stands still.',
    'Reduced motion, dark page': 'The dots are visible but stand still, with no waves, no trail and no ring on a click. '
      + 'The arrow goes to each button at once, without gliding, and does not move up and down.',
    'Reduced motion, light page': 'The same on a light page: still grey dots, no trail, no ring, and an arrow that does not glide.',
  },
  async run(operator) {
    await withManualHarness(operator, {}, async (harness) => {
      const { page, call, windowId } = await openPage(harness, 'Overlay visuals', `${harness.urls.main}/visuals.html`);
      const show = (theme: 'light' | 'dark', motion: 'no-preference' | 'reduce') => page.command('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: motion }],
      });
      const targets = ['#first', '#third', '#second'];
      let turn = 0;
      const click = async () => { toolResult(await call('click', { target: targets[turn++ % targets.length] })); };
      const dock = dockOn(page);

      await show('light', 'no-preference');
      await focusWindow(harness, windowId);
      await dock.button('Take over');
      await operator.check('Edge light');
      await operator.check('Cursor and label', click);
      await operator.check('Label fades', async () => {
        await click();
        // The label stays for 2.6 seconds.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      });
      await operator.check('Dot field, light page', click);
      await dock.click('Pause');
      await dock.button('Resume');
      await operator.check('Paused, light page');
      await dock.click('Resume');
      await dock.click('Take over');
      await dock.button('Give back');
      await operator.check('Person in control');

      await show('dark', 'no-preference');
      await dock.click('Give back');
      await dock.button('Take over');
      await operator.check('Dark page', click);
      await dock.click('Pause');
      await dock.button('Resume');
      await operator.check('Paused, dark page');
      await dock.click('Resume');
      await dock.button('Take over');

      await show('dark', 'reduce');
      await operator.check('Reduced motion, dark page', click);
      await show('light', 'reduce');
      await operator.check('Reduced motion, light page', click);
    });
  },
} satisfies ManualScript;
