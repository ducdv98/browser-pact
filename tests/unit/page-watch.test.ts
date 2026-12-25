import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { UNSEEN, watcherSource } from '../../mcp/page-watch.ts';
import type { PageReaction, Reaction, TextLook, TextSeen } from '../../mcp/page-watch.ts';

interface Watcher {
  look(text: string | null): { text: TextSeen };
  appeared(text: string, before?: TextSeen): TextLook;
  forget(text: string): void;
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
    /** How often the text is there, whether what held it at the last count is untouched, and what a count of the page takes. */
    kept: new Map(), texts: 0, held: true, countMs: 0, counted: 0,
    countPage: () => { page.counted += 1; page.held = true; now += page.countMs; return page.texts; },
    performance: { now: () => now, timeOrigin: 5 },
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
    openModal: { toString: () => '() => modal' } as never,
    countText: { toString: () => '(text, holders) => { holders.set({}, text); kept = holders; return countPage(); }' } as never, stillHeld: { toString: () => '() => held' } as never,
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

const TEXT = 'Already saved';

test('text that stays on the page costs no count of the page at a change', () => {
  const { watcher, page, change, pass } = pageWithClock();
  Object.assign(page, { texts: 1, countMs: 100 });
  watcher.look(TEXT);
  for (let i = 0; i < 50; i += 1) { pass(100); change(); }
  assert.equal(page.counted, 1);
});

test('counting a large page takes a twentieth of the time while it changes, and a fifth while the text is asked for', async () => {
  const { watcher, page, after, change, pass, took } = pageWithClock();
  Object.assign(page, { texts: 1, countMs: 100 });
  watcher.look(TEXT);
  // The page draws the old text again and again.
  const again = () => { page.held = false; change(); after(10, again); };
  again();
  assert.equal(page.counted, 2, 'The first change is looked at right away');
  await took(new Promise<void>((resolve) => { after(5_000, resolve); }));
  assert.ok(page.counted > 3 && page.counted <= 5, `${page.counted} counts in 5 s`);
  assert.equal(watcher.appeared(TEXT).restMs, 400);
  // A new action does not wait for the rest of the one before it.
  pass(10);
  watcher.look(TEXT);
  const { counted } = page;
  page.held = false;
  change();
  assert.equal(page.counted, counted + 1);
});

test('old text that went away counts again, also when the page had to be left alone at that moment', async () => {
  const { watcher, page, after, change, took } = pageWithClock();
  Object.assign(page, { texts: 1, countMs: 10 });
  const { text } = watcher.look(TEXT);
  Object.assign(page, { held: false });
  change();
  Object.assign(page, { held: false, texts: 0 });
  change();
  after(260, () => { page.texts = 1; change(); });
  await took(new Promise<void>((resolve) => { after(270, resolve); }));
  assert.equal(watcher.appeared(TEXT, text).appeared, true);
});

test('nothing of the wait for a text goes on once it has ended, or 10 s after nobody could end it', async () => {
  for (const end of ['told', 'not told'] as const) {
    const { watcher, page, after, change, took } = pageWithClock();
    Object.assign(page, { texts: 1, countMs: 100 });
    const { text } = watcher.look(TEXT);
    watcher.appeared(TEXT, text);
    // A look is due after the rest.
    page.held = false;
    change();
    const wait = (ms: number) => took(new Promise<void>((resolve) => { after(ms, resolve); }));
    if (end === 'told') {
      watcher.forget('Another text');
      watcher.forget(TEXT);
    } else await wait(10_001);
    const { counted } = page;
    for (let i = 0; i < 20; i += 1) { page.held = false; change(); await wait(1_000); }
    assert.equal(page.counted, counted, end);
    assert.equal(page.kept.size, 0, `${end}: parts that the page removed must not be kept`);
  }
});

test('after a look that failed, text that is there does not count as new, except in a new document', () => {
  for (const [before, expected] of [[UNSEEN, false], [undefined, true], [{ count: 1, document: 4 }, true], [{ count: 1, document: 5 }, false]] as const) {
    const { watcher, page } = pageWithClock();
    page.texts = 1;
    assert.equal(watcher.appeared(TEXT, before).appeared, expected, JSON.stringify(before));
    if (expected) continue;
    page.texts = 2;
    assert.equal(watcher.appeared(TEXT, before).appeared, true, 'What comes after it is new');
  }
});
