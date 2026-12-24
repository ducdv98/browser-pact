# 29: Pause goes on at Resume, and Take over is always told as such

**What to build:** An action that the Person pauses continues at Resume, as the Technical specification says, and the Agent gets `USER_IN_CONTROL` whenever the Person took over.

**Blocked by:** 25 (Tool calls do not wait longer than they need; merged)

**Status:** resolved

**What is known:** Found by ticket 11.

- [x] `browser_type` and the other input tools that are paused in the middle go on at Resume and finish; nothing is typed or clicked twice or lost. Today they end at once with `USER_IN_CONTROL` ("The Person took control of this Space"), because `watchControl` in `mcp/engine.ts` lets a pause pass only inside `browser_run`. Proved by `tests/e2e/pause.test.ts`: typing and pressing with three pauses, a click and a typing whose target moved, a drag, `browser_wait` and `waitForText`
- [x] A pause longer than two minutes gives the Agent the answer that the specification describes, and says what was already sent. Proved by the test of a real pause of 120 s in `tests/e2e/pause.test.ts`
- [x] Take over and Stop during a pause still end the action. Proved by "Take over and Stop end an action with their own code" in `tests/e2e/pause.test.ts`
- [x] Take over while the Agent looks up an element gives `USER_IN_CONTROL`, not `ELEMENT_NOT_FOUND` (`resolve` in `mcp/engine.ts`). Proved by the same test, for click, hover, scroll, screenshot and upload
- [x] Each fix starts with a failing test at the highest existing seam. All e2e tests of `pause.test.ts` that ran before the fix failed; see the comments for the one that did not run first

## What was built

- `mcp/tool-call.ts`: each call of a page tool is tied to its requests. A request that is refused because of Take over, Stop or a long pause ends the call with that code, and an ended call sends nothing more.
- `mcp/engine.ts`, `mcp/phase-two-tools.ts`: input that a pause held back finds its target again; the rest of a key burst is sent after Resume; waits use a clock that stands still during a pause.
- `shared/executor.ts`: the deadline of a running command stands still during a pause.
- Extension: `input-gate.ts` ends a burst at a pause only between keys or before a press, and says how far it got; `tab-ops.ts` returns aimed input that met a pause; `spaces.ts` tells the queue of the pause.

## Decisions for the owner to review

1. **A click, a double click, a drag or a key that has begun is finished before the pause takes effect.** Alternative: hold the button through the pause. Chrome forgets a held button when the Person moves the mouse, and the Dock could not be clicked. Undo: the `pressing` and `keysHeld` conditions in `requireControl` of `input-gate.ts`.
2. **After Resume the rest of a text goes only to the element that had the focus at the pause.** Alternative: type wherever the focus is. Undo: the `resumed` check in `input-gate.ts`.
3. **A pause longer than 120 s also ends a command that is already running**, because its deadline stands still. Alternative: let deadlines run on, so that a pause makes them fail. Undo: `setPaused` in `shared/executor.ts`.
4. **`delayMs` of `browser_wait` goes on during a pause**, because the page goes on too. Only `timeoutMs` stands still.

## Comments

- The test for the 120 s pause was first run together with the fix, so it was not seen to fail alone. The first test showed that a paused typing ended at once with `USER_IN_CONTROL`, which rules that answer out.
- The test takes two real minutes in the suite.
- A press or a text without a target goes to what has the focus when it is sent, as before, if the pause came before its first key.
- `tests/e2e/dock-click.test.ts` (ticket 23) expected that Pause ends a `browser_type`. It now expects the whole text after Resume, with nothing lost or typed twice, and the page that is slow gets a Take over after Resume. No check of a click on the Dock was removed.
