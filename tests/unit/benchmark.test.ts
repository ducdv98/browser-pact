import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createCheckpointRecord, quizQuestions, startQuizSite } from '../../bench/quiz-site.ts';
import { summarize } from '../../bench/statistics.ts';

const answers = ['a', 'b', 'c'];

test('the median, spread and sample count leave out the warm-up samples', () => {
  assert.deepEqual(summarize([900, 800, 5, 1, 3, 2, 4], 2), { median: 3, spread: 2, samples: 5 });
  assert.deepEqual(summarize([900, 4, 1, 3, 2], 1), { median: 2.5, spread: 1.5, samples: 4 });
  assert.deepEqual(summarize([7], 0), { median: 7, spread: 0, samples: 1 });
});

test('one slow sample moves neither the median nor the spread much', () => {
  assert.deepEqual(summarize([1, 2, 3, 4, 5000], 0), { median: 3, spread: 2, samples: 5 });
});

test('a figure is rounded up to a microsecond, so rounding never hides a miss', () => {
  assert.equal(summarize([0.60001], 0).median, 0.601);
  assert.equal(summarize([0.6], 0).median, 0.6);
});

test('statistics without a sample left are refused', () => {
  assert.throws(() => summarize([], 0), /sample/);
  assert.throws(() => summarize([1, 2], 2), /sample/);
});

test('right answers in order reach every checkpoint', () => {
  const record = createCheckpointRecord(answers);
  assert.deepEqual([record.round, record.finished, record.reached], [1, false, []]);
  assert.deepEqual(answers.map((answer, index) => record.answer(index + 1, answer)), ['reached', 'reached', 'reached']);
  assert.deepEqual([record.finished, record.reached], [true, [1, 2, 3]]);
});

test('a repeated answer changes nothing: the first one stands', () => {
  const record = createCheckpointRecord(answers);
  record.answer(1, 'a');
  assert.equal(record.answer(1, 'a'), 'ignored');
  assert.equal(record.answer(1, 'wrong'), 'ignored');
  assert.deepEqual([record.round, record.reached], [2, [1]]);
  assert.equal(record.answer(2, 'wrong'), 'missed');
  assert.equal(record.answer(2, 'b'), 'ignored');
  assert.equal(record.answer(3, 'c'), 'reached');
  assert.deepEqual([record.finished, record.reached], [true, [1, 3]]);
  assert.equal(record.answer(3, 'c'), 'ignored');
  assert.deepEqual(record.reached, [1, 3]);
});

test('an answer to a later round, or to no round, does not count', () => {
  const record = createCheckpointRecord(answers);
  for (const round of [3, 2, 0, -1, 4, 1.5, NaN]) assert.equal(record.answer(round, answers[round - 1] ?? 'a'), 'ignored');
  assert.deepEqual([record.round, record.reached], [1, []]);
  assert.equal(record.answer(1, 'a'), 'reached');
  assert.equal(record.answer(2, 'b'), 'reached');
  assert.deepEqual(record.reached, [1, 2]);
});

async function quiz(t: TestContext) {
  const site = await startQuizSite();
  t.after(() => site.stop());
  const run = site.newRun();
  const post = (round: number, choice?: string) => fetch(`${run.url}round/${round}`, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(choice === undefined ? {} : { choice }),
  });
  return { site, run, post };
}

test('the quiz site judges ten rounds on the server and names no right answer', async (t) => {
  const { run, post } = await quiz(t);
  assert.equal(quizQuestions.length, 10);
  assert.match(await fetch(run.url).then((page) => page.text()), /href="round\/1"/);
  for (const [index, { question, choices, answer }] of quizQuestions.entries()) {
    assert.ok(choices.includes(answer));
    const page = await fetch(`${run.url}round/${index + 1}`).then((response) => response.text());
    assert.ok(page.includes(question));
    for (const choice of choices) assert.equal(page.split(`value="${choice}"`).length, 2, choice);
    // The choices are alike but for their text, so the page does not give the right one away.
    const labels = choices.map((choice) => page.split('\n').find((line) => line.includes(`value="${choice}"`))!.replaceAll(choice, ''));
    assert.equal(new Set(labels).size, 1);
    const reply = await post(index + 1, answer);
    assert.equal(reply.status, 303);
    assert.equal(new URL(reply.headers.get('location')!, reply.url).href, `${run.url}${index === 9 ? 'result' : `round/${index + 2}`}`);
  }
  assert.deepEqual([run.record.finished, run.record.reached], [true, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]);
  assert.match(await fetch(`${run.url}result`).then((page) => page.text()), /10 of 10/);
});

test('the quiz site sends repeated and out-of-order answers back to the open round', async (t) => {
  const { run, post } = await quiz(t);
  const next = async (round: number, choice?: string) => {
    const reply = await post(round, choice);
    return reply.headers.get('location') ?? reply.status;
  };
  assert.equal(await next(5, quizQuestions[4].answer), '1');
  assert.equal(await next(1, quizQuestions[0].answer), '2');
  assert.equal(await next(1, quizQuestions[0].answer), '2');
  assert.equal(await next(2), 400);
  assert.equal(await next(2, 'not a choice'), 400);
  assert.deepEqual([run.record.round, run.record.reached], [2, [1]]);
});

test('every run has its own record, and other addresses do not exist', async (t) => {
  const { site, run, post } = await quiz(t);
  await post(1, quizQuestions[0].answer);
  const second = site.newRun();
  assert.notEqual(second.url, run.url);
  assert.deepEqual([run.record.reached, second.record.reached], [[1], []]);
  const { origin } = new URL(run.url);
  for (const path of ['/', '/9/', '/1/round/0', '/1/round/11', '/1/record']) assert.equal((await fetch(origin + path)).status, 404, path);
  assert.equal((await fetch(`${origin}/practice`)).status, 200);
});
