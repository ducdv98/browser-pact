import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionFile, demoSteps, frameList, keepPace, videoSeconds } from '../e2e/demo-video.ts';

test('the captions follow the steps: each stays until the next one', () => {
  const file = captionFile([{ at: 0, caption: 'The Agent drives.' }, { at: 2.5 }, { at: 12, caption: 'You take over.' }], 75.25);
  assert.equal(file, [
    'WEBVTT', '',
    '00:00.000 --> 00:12.000 position:3% size:60% align:start', 'The Agent drives.', '',
    '00:12.000 --> 01:15.250 position:3% size:60% align:start', 'You take over.', '',
  ].join('\n'));
});

test('each frame is shown until the next, from the first second of the video to its last', () => {
  const list = frameList([{ file: 'a.jpg', at: -0.8 }, { file: 'b.jpg', at: -0.1 }, { file: 'c.jpg', at: 1 }, { file: 'd.jpg', at: 9 }], 4);
  assert.equal(list, [
    'ffconcat version 1.0',
    "file 'b.jpg'", 'duration 1.0000',
    "file 'c.jpg'", 'duration 3.0000',
    // The concat reader ignores the duration of the last file, unless the file is named again.
    "file 'c.jpg'", '',
  ].join('\n'));
  assert.throws(() => frameList([{ file: 'late.jpg', at: 0.5 }], 4), /no picture of the start/);
});

test('every step starts at its time, however long the step before it took', async () => {
  let time = 0;
  const wait = async (seconds: number) => { time += seconds; };
  const started: [string, number][] = [];
  const step = (name: string, at: number, takes: number) => ({
    at, async run() { started.push([name, time]); time += takes; },
  });
  await keepPace([step('a', 0, 1.5), step('b', 2, 0.1), step('c', 5, 3.4), step('d', 8, 0)], { now: () => time, wait, end: 10 });
  assert.deepEqual(started.map(([name]) => name), ['a', 'b', 'c', 'd']);
  assert.deepEqual(started.map(([, at]) => Math.round(at * 10) / 10), [0, 2, 5, 8.4]);
  assert.equal(time, 10);
  time = 0;
  await assert.rejects(keepPace([step('slow', 0, 4), step('next', 2, 0)], { now: () => time, wait, end: 5 }), /step at 2 s started 2\.0 s late/);
  // The machine can also stall while the script waits for the next step.
  time = 0;
  const stalled = async (seconds: number) => { time += seconds + 1; };
  await assert.rejects(keepPace([step('first', 0, 0), step('next', 2, 0)], { now: () => time, wait: stalled, end: 5 }), /step at 2 s started 1\.0 s late/);
});

test('the steps of the demo are in order, leave time to read, and show Take over and Give back', () => {
  const steps = demoSteps({ demo: {} } as Parameters<typeof demoSteps>[0]);
  const times = steps.map(({ at }) => at);
  assert.equal(times[0], 0);
  assert.deepEqual(times, times.toSorted((a, b) => a - b));
  const captions = steps.filter(({ caption }) => caption);
  for (const [index, { at, caption }] of captions.entries()) {
    const seconds = (captions[index + 1]?.at ?? videoSeconds) - at;
    assert.ok(caption!.length / seconds <= 20, `${caption} is shown for ${seconds} s`);
  }
  const text = captions.map(({ caption }) => caption).join(' ');
  assert.match(text, /Take over/);
  assert.match(text, /Give back/);
});
