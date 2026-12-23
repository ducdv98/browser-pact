import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { watcherSource } from '../../mcp/page-watch.ts';
import type { PageReaction, Reaction } from '../../mcp/page-watch.ts';

interface Watcher {
  look(text: string | null): object;
  react(how: Reaction, modalBefore: boolean): Promise<PageReaction>;
  settle(idleMs: number): Promise<true>;
}

/** A page whose clock moves only when the test moves it, so every limit can be tried to the millisecond. */
function pageWithClock() {
  let now = 1_000;
  const due: { at: number; run: () => void }[] = [];
  const at = (ms: number, run: () => void) => { due.push({ at: now + ms, run }); };
  const listeners = new Map<string, (event: object) => void>();
  let changed: ((records: object[]) => void) | undefined;
  const page = {
    animations: [] as object[], frame: null as object | null, modal: null as object | null,
    performance: { now: () => now },
    scheduler: { postTask: (_run: () => void, { delay = 0 } = {}) => new Promise<void>((resolve) => at(delay, resolve)) },
    requestAnimationFrame: (run: () => void) => at(16, run),
    location: { href: 'https://shop.example/' },
    MutationObserver: class {
      constructor(run: (records: object[]) => void) { changed = run; }
      observe() { /* The test tells of changes itself. */ }
    },
    addEventListener: (type: string, run: (event: object) => void) => { listeners.set(type, run); },
    document: {
      title: 'Shop', querySelector: () => page.frame, querySelectorAll: () => [], getAnimations: () => page.animations,
    },
  };
  const context = createContext(Object.assign(page, { window: page }));
  const watcher = runInContext(watcherSource({
    openModal: { toString: () => '() => modal' } as never, countText: () => 0,
  }), context) as Watcher;
  return {
    watcher, page,
    /** What the page does `ms` after now. */
    after: at,
    change: () => changed!([{ type: 'attributes', target: { localName: 'p' } }]),
    click: () => listeners.get('click')!({ isTrusted: true }),
    pass(ms: number) { now += ms; },
    /** Runs the clock until the answer is there, and says how long it took. */
    async took(answer: Promise<unknown>) {
      const start = now;
      let done = false;
      void answer.then(() => { done = true; });
      for (;;) {
        await turn();
        if (done) return now - start;
        due.sort((a, b) => a.at - b.at);
        const next = due.shift();
        assert.ok(next, 'The page waits for something that never comes');
        now = Math.max(now, next.at);
        next.run();
      }
    },
  };
}

test('a receipt waits for a modal only while the page reacts, and up to 100 ms after the input', async () => {
  const modal = { name: 'Review', buttons: [] };
  for (const [reacts, allowMs, opensAt, expectedMs] of [
    // Without a sign of a reaction the answer comes at once.
    [false, 0, 60, 0], [false, 60, 50, 66], [false, 60, 61, 60], [true, 0, 60, 76], [true, 0, 99, 115], [true, 0, 101, 100],
  ] as const) {
    const { watcher, page, after, change, click, pass, took } = pageWithClock();
    watcher.look(null);
    pass(1);
    click();
    if (reacts) change();
    after(opensAt, () => { page.modal = modal; change(); });
    const answer = watcher.react({ allowMs }, false);
    const name = JSON.stringify({ reacts, allowMs, opensAt });
    assert.equal(await took(answer), expectedMs, name);
    assert.deepEqual({ ...(await answer).modal }, expectedMs > opensAt ? modal : {}, name);
  }
});

test('the time since the input counts, unless the page is asked again later', async () => {
  for (const [how, expectedMs] of [[{ allowMs: 60 }, 20], [{ allowMs: 60, fromNow: true }, 60], [{ allowMs: 30 }, 0]] as const) {
    const { watcher, click, pass, took } = pageWithClock();
    watcher.look(null);
    pass(5);
    click();
    pass(40);
    assert.equal(await took(watcher.react(how, false)), expectedMs, JSON.stringify(how));
  }
});

test('a picture waits for 120 ms without a change, for short animations, and never longer than 1.5 s', async () => {
  const animation = (left: number, duration = 1_000) => ({
    playState: 'running', playbackRate: 1, currentTime: duration - left, effect: { getComputedTiming: () => ({ endTime: duration }) },
  });
  const settle = async (prepare: (page: ReturnType<typeof pageWithClock>) => void, idleMs = 10_000) => {
    const page = pageWithClock();
    page.pass(10_000);
    prepare(page);
    return page.took(page.watcher.settle(idleMs));
  };
  assert.equal(await settle(() => undefined), 0, 'A page that has been quiet');
  assert.equal(await settle(() => undefined, 50), 70, 'A tool that acted 50 ms ago');
  assert.equal(await settle(({ change, pass }) => { change(); pass(100); }), 20, 'A change 100 ms ago');
  assert.equal(await settle(({ change, after }) => { change(); after(100, change); }), 220, 'A change while it waits');
  assert.equal(await settle(({ page }) => { page.frame = {}; }), 120, 'A frame, whose changes nobody sees');
  assert.equal(await settle(({ change, after }) => { const again = () => { change(); after(100, again); }; again(); }), 1_500, 'Changes without end');
  assert.equal(await settle(({ page }) => { page.animations = [animation(Infinity, Infinity), animation(501, 60_000)]; }), 0, 'Animations that take long');
  assert.equal(await settle(({ page, after }) => { page.animations = [animation(300)]; after(300, () => { page.animations = []; }); }), 300, 'A short fade');
});
