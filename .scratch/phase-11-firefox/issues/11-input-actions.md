# 11: Agent input under permits

Status: done
Category: enhancement
Blocked by: 09, 10
Spec: [../spec.md](../spec.md)

## What to build

`browser_click`, `browser_type`, `browser_press`, `browser_hover`, `browser_scroll`, `browser_select`, with the Shield admitting exactly the Agent's events, a mouse pointer, and one input step per command, where a whole click is one step.

## Acceptance

- The input tests for these tools pass against Firefox.
- Input race: no human click reaches the page during an Agent typing burst, and all Agent keys land.
- A press without its click is reported as `INPUT_INTERRUPTED`.
- Take over and Stop take effect between two steps of a long input.

## Comments

**2026-12-28, from ticket 01.** Send a click as one step under one permit. Three steps lost 8-11 clicks in 100 at 5 clicks a second and all of them while the Person hammered; one step lost 0-1 and 13-15. Take over takes effect between clicks. Permits need deadlines and re-asking: one went unanswered for 8 s on a loaded machine. Input dropped under an HTTP sign-in prompt shows as a permit that saw nothing.

2026-12-28: Built, reviewed and merged. Typecheck, build, 314 unit tests, 47 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI.

- The Firefox tests are new ones; the Chrome input tests were not run against Firefox.
- Not test-first throughout: most of the first build was written before its tests.
- Limits: text is typed key by key; text with a tab or a private-use character is refused; a newline is `Shift+Enter` and is dropped in a single-line input; JavaScript dialogs are not reported or answerable (ticket 12); receipts list no network requests (ticket 14).
- Not tested in real Firefox: `INPUT_BLOCKED` and `humanlike` clicks.
- A tool script runs with the page's origin, and timers it leaves can outlive Take over or Stop. Chrome has no extra gate on `browser_evaluate` either.
- The review fixes were not reviewed a second time.

2026-12-29: The input-race test is intermittent. Under the Person's dead-key input the page can see one or two extra `input` events (401 or 402 for 400 keys), on this ticket's own code too. The field's text is correct and no click or key of the Person landed. To be fixed separately.

2026-12-29: Race fixed and merged. Typecheck, 329 unit tests, 68 Firefox tests and all 53 Chrome e2e files pass on the final code; not run in CI, and the fix had no separate review.

- Cause: the Person's composed text was ended too late, so the page saw extra `input` events, and a field could stay composing so that the Agent's typing fired none.
- The page can still see `blur`, `focus`, sometimes `change`, and a `style` change on a text field. Untried: IBus-style input methods, `designMode`, keeping the scroll position of a text area.
- Seen once, cause unknown: `browser_type fills fields, in frames too, and every character arrives` failed in one full run. It passed 40 times alone on the fixed tree and in the next full run.
- The cross-origin race test can end in `USER_IN_CONTROL` when its simulated Person presses Tab and then Return between Agent batches, which is Take over on the Dock. Inferred from a probe, not caught in the test itself.

**2026-12-29, open bug.** In one run of about 15 of "Composed text of the Person during the Agent's typing is nothing to an input", a `c` the Agent typed was missing from the field. It is a real lost key in the composed-text handling; the cause is not known and it did not recur in 14 later runs.

2026-12-30: The lost key was seen again, in "Composed text of the Person during the Agent's typing is nothing to a text area", in one full run.

2026-12-30: The lost key is fixed. Checked locally; not run in CI.

- Cause: Firefox gives the page no key pressed while the Person's text is being composed. When only the key's release arrived, the step counted as delivered. Seen in the gate's log under load on all four cores: the permit saw the `keyup` and no `keydown`.
- Fix: a key step whose key never arrived while composed text was seen is sent again (`extension/src/overlay-gate.ts`, `tests/unit/overlay-gate.test.ts`). No end-to-end test forces the drop. A key with Alt, Control or Meta, and a function key, is never sent again for this, because Firefox may have kept it as its own shortcut; such a key can still be lost.
- Still open, also before the fix: with all cores busy, the page sometimes hears no `input` event for a character that the field did get (5 of 24 runs of 100 keys). It can fail the composed-text tests in `tests/firefox/composition.e2e.ts`. Cause not known.
