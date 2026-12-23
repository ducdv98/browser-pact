import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';
import { serveSite } from './site-server.ts';

const scenes = {
  'Desktop, light theme': { width: 1280, theme: 'light' },
  'Desktop, dark theme': { width: 1280, theme: 'dark' },
  'Phone, light theme': { width: 360, theme: 'light' },
  'Phone, dark theme': { width: 360, theme: 'dark' },
} as const;

export default {
  item: 'manual-site',
  title: 'Product site',
  points: {
    'Desktop, light theme': 'Without scrolling, the page says that an AI agent works in your Chrome and that you can take over, and shows the video with '
      + 'its Dock. Scroll to the end: all text is easy to read, and nothing overlaps, is cut off or looks out of place.',
    'Desktop, dark theme': 'The same page in dark colours, with everything as easy to read. Only the video stays light.',
    'Phone, light theme': 'The page is as wide as a phone, in one column. Scroll to the end: the text is large enough, nothing is cut off, '
      + 'and the page does not move sideways.',
    'Phone, dark theme': 'The same narrow page in dark colours, with everything as easy to read.',
    Video: 'Nothing plays by itself. Press Play the demo: the video plays without sound, the controls of the browser fade after a few seconds, and the captions fit and do not cover the Dock in the video.',
    'Video on a phone': 'Press Play the demo on the narrow page: the captions can be read and do not cover the Dock in the video.',
    'Sample Dock': 'The page has a red edge and dots. Take over removes both, Give back brings them back, and Pause makes them amber until Resume.',
    'Keyboard only': 'Do not use the mouse. Tab goes through all links and buttons in the order they are read, always with a clear ring. '
      + 'Enter works on Take over, Give back and Play the demo.',
    Links: 'Install goes down to the install steps. Source, Security, Releases, Issues, the licence, the privacy section and all install steps open the '
      + 'right page on GitHub; use the Back button to return.',
    Truth: 'Read the whole text. Every sentence is true for this release, and a person who does not know browser-pact can follow it.',
  },
  async run(operator) {
    const site = await serveSite();
    try {
      await withManualHarness(operator, {}, async (harness) => {
        const page = await harness.person.open(site.url);
        const show = async ({ width, theme }: typeof scenes[keyof typeof scenes]) => {
          await page.command('Emulation.setDeviceMetricsOverride', {
            // The page keeps the height of the window, so the Person sees all of it.
            width, height: 0, deviceScaleFactor: 0, mobile: width === 360,
          });
          await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
          await page.command('Page.navigate', { url: site.url });
          await page.command('Page.bringToFront');
        };
        for (const [point, scene] of Object.entries(scenes)) {
          await show(scene);
          await operator.check(point);
        }
        for (const point of ['Video', 'Video on a phone', 'Sample Dock', 'Keyboard only', 'Links', 'Truth']) {
          await show(scenes[point === 'Video on a phone' ? 'Phone, light theme' : 'Desktop, light theme']);
          await operator.check(point);
        }
      });
    } finally {
      site.close();
    }
  },
} satisfies ManualScript;
