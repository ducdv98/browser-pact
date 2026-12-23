import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

type Frame = { jpeg: Buffer; width: number; height: number; at: number };
type Status = { active: boolean; recording: string; frames: number; bytes: number };
type Timeline = {
  frames: { file: string; ms: number }[];
  actions: { op: string; point: { x: number; y: number }; ms: number }[];
  steps: { title: string; requests: { method: string; url: string; status: number; purpose: string }[]; ms: number }[];
};
type Recorder = {
  start(options?: { live?: boolean; maxMinutes?: number }): Promise<Status>;
  status(): Status;
  addAction(action: { op: string; point: { x: number; y: number } }): void;
  addStep(step: Omit<Timeline['steps'][number], 'ms'>): void;
  finalise(): Promise<{ recording: string; directory: string; timeline: Timeline }>;
  cleanup(): Promise<void>;
  exportVideo(options: {
    recording: string; format: 'mp4' | 'gif'; ffmpeg: string;
    render: () => AsyncIterable<Buffer>;
  }): Promise<{ path: string }>;
};

async function fixture(t: TestContext, writeFrame?: (file: string, jpeg: Buffer) => Promise<number>, startDelay = 0, firstFrame?: string) {
  const modulePath = '../../mcp/recorder.ts';
  const { Recorder } = await import(modulePath);
  const directory = await mkdtemp(join(tmpdir(), 'recorder-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse('2026-12-20T14:03:00Z');
  let onFrame: ((frame: Frame) => Promise<void>) | undefined;
  let timer: { at: number; fire(): Promise<void> } | undefined;
  const configurations: { quality: number; maxWidth: number; maxHeight: number }[] = [];
  let stops = 0;
  const recorder: Recorder = new Recorder({
    directory,
    now: () => now,
    schedule: (ms: number, fire: () => Promise<void>) => {
      timer = { at: now + ms, fire };
      return () => { timer = undefined; };
    },
    frameSource: {
      async start(settings: typeof configurations[number], receive: (frame: Frame) => Promise<void>) {
        configurations.push(settings);
        now += startDelay;
        onFrame = receive;
        if (firstFrame !== undefined) void receive({ jpeg: Buffer.from(firstFrame), width: 640, height: 480, at: now });
        return async () => { stops++; onFrame = undefined; };
      },
    },
    writeFrame,
  });
  t.after(async () => {
    if (recorder.status()?.active) await recorder.finalise();
  });
  return {
    recorder, directory, configurations, stops: () => stops, now: () => now,
    async advance(ms: number) {
      now += ms;
      if (timer && timer.at <= now) await timer.fire();
    },
    async frame(content: string) {
      assert.ok(onFrame, 'A started recording should accept screencast frames');
      await onFrame({ jpeg: Buffer.from(content), width: 640, height: 480, at: now });
    },
  };
}

test('stores changed frames at no more than 10 fps and writes a timestamped timeline', async (t) => {
  const { recorder, frame, advance, configurations, stops } = await fixture(t);
  const { recording } = await recorder.start({ live: false });
  assert.match(recording, /^\d{8}-\d{6}-[\da-z]{4}$/i);
  assert.deepEqual(configurations, [{ quality: 70, maxWidth: 1920, maxHeight: 1200 }]);

  await frame('first jpeg');
  await advance(40);
  await frame('too soon');
  await advance(80);
  await frame('first jpeg');
  recorder.addAction({ op: 'click', point: { x: 42, y: 51 } });
  recorder.addStep({ title: 'Get shipping', requests: [
    { method: 'POST', url: '/api/shipping', status: 500, purpose: 'Calculates shipping' },
  ] });
  await advance(80);
  await frame('second jpeg');
  assert.equal(recorder.status().frames, 2);
  assert.equal(recorder.status().bytes, Buffer.byteLength('first jpegsecond jpeg'));

  const saved = await recorder.finalise();
  assert.equal(saved.recording, recording);
  assert.equal(stops(), 1);
  assert.equal(recorder.status().active, false);
  assert.deepEqual((await recorder.finalise()).timeline, saved.timeline);
  assert.equal(stops(), 1);
  const timeline: Timeline = JSON.parse(await readFile(join(saved.directory, 'timeline.json'), 'utf8'));
  assert.deepEqual(timeline, saved.timeline);
  assert.deepEqual(timeline.frames.map(({ ms }) => ms), [0, 200]);
  assert.deepEqual(timeline.actions, [{ op: 'click', point: { x: 42, y: 51 }, ms: 120 }]);
  assert.equal(timeline.steps[0]?.title, 'Get shipping');
  assert.equal(timeline.steps[0]?.requests[0]?.purpose, 'Calculates shipping');
  assert.equal(timeline.steps[0]?.ms, 120);
  for (const [index, frame] of timeline.frames.entries()) {
    assert.equal(await readFile(join(saved.directory, frame.file), 'utf8'), ['first jpeg', 'second jpeg'][index]);
    assert.equal((await stat(join(saved.directory, frame.file))).mode & 0o077, 0);
  }
  for (const path of [saved.directory, join(saved.directory, 'frames'), join(saved.directory, 'timeline.json')]) {
    assert.equal((await stat(path)).mode & 0o077, 0);
  }
});

test('auto-finalises at maxMinutes, including the five minute default, and allows restarting', async (t) => {
  const { recorder, advance, frame, configurations } = await fixture(t);
  const first = await recorder.start();
  assert.deepEqual(configurations, [{ quality: 60, maxWidth: 1920, maxHeight: 1200 }]);
  await frame('first recording');
  await advance(299_999);
  assert.equal(recorder.status().active, true);
  await advance(1);
  assert.equal(recorder.status().active, false);
  assert.equal((await recorder.finalise()).timeline.frames.length, 1);
  const second = await recorder.start({ maxMinutes: 0.1 });
  assert.notEqual(second.recording, first.recording);
  assert.equal(second.frames, 0);
  await frame('second recording');
  await advance(6_000);
  assert.equal(recorder.status().active, false);
  assert.equal((await recorder.finalise()).timeline.frames.length, 1);
  await assert.rejects(() => recorder.start({ maxMinutes: 16 }), { code: 'BAD_REQUEST' });
});

test('auto-finalises at the 400 MB storage limit', async (t) => {
  const { recorder, frame, advance, stops } = await fixture(t, async (path, jpeg) => {
    await writeFile(path, jpeg, { mode: 0o600 });
    // Charge the recorder for large frames without creating large test files.
    return 100 * 1024 * 1024;
  });
  await recorder.start();
  for (let index = 1; index <= 4; index++) {
    await frame(`frame ${index}`);
    await advance(120);
  }
  assert.equal(recorder.status().active, false);
  assert.equal(stops(), 1);
  assert.equal((await recorder.finalise()).timeline.frames.length, 4);
});

test('time spent waiting for a paused capture does not count against its duration', async (t) => {
  const { recorder, frame, advance } = await fixture(t, undefined, 10_000);
  await recorder.start({ maxMinutes: 0.1 });
  await frame('after Resume');
  await advance(5_999);
  assert.equal(recorder.status().active, true);
  await advance(1);
  assert.equal(recorder.status().active, false);
  assert.deepEqual((await recorder.finalise()).timeline.frames.map(({ ms }) => ms), [0]);
});

test('retention removes recordings older than seven days and keeps recent bundles', async (t) => {
  const { recorder, directory, now } = await fixture(t);
  const recordings = [
    { id: '20261212-140300-a001', age: 8 },
    { id: '20261214-140300-a002', age: 6 },
  ];
  for (const { id, age } of recordings) {
    const path = join(directory, id, 'timeline.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{}');
    const date = new Date(now() - age * 86_400_000);
    await utimes(dirname(path), date, date);
    await utimes(path, date, date);
  }
  await recorder.cleanup();
  assert.deepEqual(await readdir(directory), [recordings[1].id]);
});

test('video export pipes rendered frames to ffmpeg and reports FFMPEG_MISSING for an absent binary', async (t) => {
  const { recorder, frame, directory } = await fixture(t);
  await recorder.start();
  await frame('source jpeg');
  const { recording } = await recorder.finalise();
  const ffmpeg = join(directory, 'fake-ffmpeg');
  await writeFile(ffmpeg, `#!/bin/sh
if [ "$1" = "-version" ]; then echo 'ffmpeg version fixture'; exit 0; fi
for output; do :; done
cat > "$output"
`, { mode: 0o700 });
  async function* render() { yield Buffer.from('rendered frame'); }
  const video = await recorder.exportVideo({ recording, ffmpeg, format: 'mp4', render });
  assert.match(video.path, /\.mp4$/);
  assert.equal(await readFile(video.path, 'utf8'), 'rendered frame');
  await assert.rejects(() => recorder.exportVideo({
    recording, ffmpeg: join(directory, 'missing-ffmpeg'), format: 'gif', render,
  }), { code: 'FFMPEG_MISSING' });
});

test('a start waits until the frame that came with it is stored', async (t) => {
  const { recorder } = await fixture(t, async (file, jpeg) => {
    await delay(50);
    await writeFile(file, jpeg);
    return jpeg.length;
  }, 0, 'first');
  assert.equal((await recorder.start()).frames, 1);
  await recorder.finalise();
});
