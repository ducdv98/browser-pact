import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDemoApp } from '../../demo/app/server.ts';
import { privateWords } from '../../scripts/evidence.ts';
import { ffmpegSkipReason } from '../../scripts/g4-files.ts';
import { ffmpegMissing, recordDemo, videoSeconds, videoSize } from './demo-video.ts';
import { withHarness } from './harness.ts';

test('the demo video has the same length and size each time, no sound and no personal data', { timeout: 180_000 }, async (t) => {
  if (ffmpegMissing()) return t.skip(ffmpegSkipReason);
  const kept = process.env.DEMO_VIDEO_DIR;
  const folder = kept ?? await mkdtemp(join(tmpdir(), 'demo-video-'));
  const app = await startDemoApp({ port: 0 });
  try {
    // A test machine may be slow. The manual script allows half a second.
    await withHarness({}, async (harness) => {
      t.diagnostic(JSON.stringify(await recordDemo(harness, app.url, folder, 5)));
    });
    const invoices = await fetch(`${app.url}/invoices`);
    assert.equal(invoices.status, 200);
    assert.match(await invoices.text(), /FW-1049[\s\S]*?Morrowvale Labs[\s\S]*?>Sent<[\s\S]*?\$1,252\.80/);
    assert.deepEqual((await readdir(folder)).sort(), ['demo.jpg', 'demo.mp4', 'demo.vtt']);
    const probe = (file: string, entries: string) => {
      const { stdout, stderr } = spawnSync('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'json', join(folder, file)], { encoding: 'utf8' });
      assert.equal(stderr, '');
      return JSON.parse(stdout);
    };
    const { streams, format } = probe('demo.mp4', 'stream=codec_name,pix_fmt,width,height,nb_frames:format=duration:format_tags');
    assert.deepEqual(streams, [{ codec_name: 'h264', pix_fmt: 'yuv420p', ...videoSize, nb_frames: String(videoSeconds * 25) }]);
    assert.equal(Number(format.duration), videoSeconds);
    assert.deepEqual(Object.keys(format.tags ?? {}).filter((name) => !['major_brand', 'minor_version', 'compatible_brands'].includes(name)), []);
    assert.partialDeepStrictEqual(probe('demo.jpg', 'stream=width,height').streams[0], videoSize);
    assert.ok((await stat(join(folder, 'demo.mp4'))).size < 5_000_000);
    for (const file of await readdir(folder)) {
      const bytes = await readFile(join(folder, file), 'latin1');
      for (const word of ['/home/', '/Users/', '/tmp/', ...privateWords()]) assert.ok(!bytes.includes(word), `${file} holds a path or a name of this machine`);
    }
  } finally {
    await app.close();
    if (!kept) await rm(folder, { recursive: true, force: true });
  }
});
