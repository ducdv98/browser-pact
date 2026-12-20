import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Agent field maths is added by a later ticket.
import { falloff, rippleRadius, shouldRequestFrame, springStep } from '../../extension/src/agent-field-math.ts';

test('the critically damped cursor spring uses omega 16 and converges without overshoot', () => {
  const initial = { position: 0, velocity: 0 };
  const goal = 100;
  const time = 1 / 16;
  const next = springStep(initial, goal, time);
  assert.ok(Math.abs(next.position - goal * (1 - 2 / Math.E)) < 0.001);
  assert.ok(Math.abs(next.velocity - goal * 16 / Math.E) < 0.001);
  let state = initial;
  for (let frame = 0; frame < 60; frame++) {
    const stepped = springStep(state, goal, 1 / 60);
    assert.ok(stepped.position >= state.position && stepped.position <= goal);
    state = stepped;
  }
  assert.ok(Math.abs(state.position - goal) < 0.01);
});

test('trail falloff has finite support and ripple radius grows at 200 pixels per second', () => {
  assert.equal(falloff(0), 1);
  assert.equal(falloff(0.5), 0.5625);
  assert.equal(falloff(1), 0);
  assert.equal(falloff(1.5), 0);
  assert.equal(rippleRadius(0), 0);
  assert.equal(rippleRadius(0.25), 50);
  assert.equal(rippleRadius(0.5), 100);
});

test('ambient drawing is capped at 30 fps and static or hidden fields stop requesting frames', () => {
  const ambient = { visible: true, reducedMotion: false, paused: false, settled: true,
    pointerActive: false, elapsedMs: 1000 / 60 };
  assert.equal(shouldRequestFrame(ambient), false);
  assert.equal(shouldRequestFrame({ ...ambient, elapsedMs: 1000 / 30 }), true);
  assert.equal(shouldRequestFrame({ ...ambient, pointerActive: true }), true);
  for (const state of [{ paused: true }, { reducedMotion: true }, { visible: false }]) {
    assert.equal(shouldRequestFrame({ ...ambient, elapsedMs: 100, ...state }), false);
  }
});
