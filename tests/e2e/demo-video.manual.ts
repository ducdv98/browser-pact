import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDemoApp } from '../../demo/app/server.ts';
import { ffmpegMissing, recordDemo, videoSeconds } from './demo-video.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';

const types = { 'demo.mp4': 'video/mp4', 'demo.jpg': 'image/jpeg', 'demo.vtt': 'text/vtt' };
const player = `<!doctype html><html lang="en"><title>Demo video</title>
<video src="demo.mp4" poster="demo.jpg" controls style="display:block;margin:auto;max-width:100%">
<track src="demo.vtt" kind="captions" srclang="en" label="English" default></video></html>`;

/** Shows the files as the site does. A page from the disk cannot load captions. */
async function serve(folder: string) {
  const server = createServer((req, res) => {
    const name = req.url!.slice(1);
    if (name === '') return res.setHeader('Content-Type', 'text/html').end(player);
    if (!(name in types)) return res.writeHead(404).end();
    readFile(join(folder, name)).then(
      (bytes) => res.setHeader('Content-Type', types[name as keyof typeof types]).end(bytes), () => res.writeHead(500).end());
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => { server.close(); server.closeAllConnections(); },
  };
}

export default {
  item: 'manual-demo-video',
  title: 'Demo video',
  points: {
    Steps: 'Play the video in the window that opened. The Agent opens Morrowvale Labs and starts an invoice. You change the quantity to '
      + '24 seats. The Agent applies a discount, sets the payment terms and PO number, and opens the preview. You check and send the invoice. '
      + 'The movement is smooth, the text is sharp, and the captions keep the Dock and invoice controls visible.',
    'Take over': 'A pointer with the label You presses Take over. The red edge, the dots and the red arrow go away at once, and come back after Give back.',
    'Same as before': 'Compared with site/demo.mp4 of the last release: the same steps at the same times and the same size. Only what was changed '
      + 'in the product looks different. Answer y when there is no earlier video.',
    'No personal data': 'Look through the video and its poster. The capture shows Fernway Billing with fictional customer details and the Dock. '
      + 'Check for any personal information, local paths, browser chrome, other windows, or notifications.',
  },
  async run(operator) {
    if (ffmpegMissing()) throw new Error('This script needs ffmpeg. Install it (on macOS: brew install ffmpeg) and start again.');
    const folder = await mkdtemp(join(tmpdir(), 'bp-demo-video-'));
    const app = await startDemoApp({ port: 0 });
    const site = await serve(folder);
    let accepted = true;
    try {
      await withManualHarness(operator, {}, async (harness) => {
        operator.print(`\nRecording ${videoSeconds} seconds. Do not use the mouse or the keyboard until it is done...`);
        await recordDemo(harness, app.url, folder);
        const page = await harness.person.open(site.url);
        await page.command('Page.bringToFront');
        for (const point of Object.keys(this.points)) {
          if (await operator.check(point) === 'fail') accepted = false;
        }
      });
      if (!accepted) return operator.print('\nThe files in site/ are unchanged.');
      const output = fileURLToPath(new URL('../../site/', import.meta.url));
      await mkdir(output, { recursive: true });
      for (const name of Object.keys(types)) await copyFile(join(folder, name), join(output, name));
      operator.print('\nSaved demo.mp4, demo.jpg and demo.vtt in site/. To go back to the earlier ones: git restore site');
    } finally {
      site.close();
      await app.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
} satisfies ManualScript;
