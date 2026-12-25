# 30: An Agent's click does not take the Person's focus on Linux

**What to build:** On Linux, a Person who types in another window keeps the focus and loses no key while the Agent clicks in its Space.

**Blocked by:** 16 (the script for the focus guard; its code is merged)

**Status:** resolved (one box stays open as an accepted limit, for the owner to review: a key can be lost at a press, because Chrome on Linux takes the focus at each one)

**What is known:** Found by tickets 11 and 16. `activateBeforePress` in `extension/src/background/focus-client.ts` asks for the focus before each press. On X11 the Agent's window came to the front. On Wayland (mutter) it took the focus when the Person had just typed in another window of the same browser, and 40 keys typed after the click were lost. macOS does not take this path. The Technical specification describes the request, but not this effect.

- [x] It is known, with a test or a recorded measurement, what fails without the request, per display mode (headless, Xvfb, openbox, Wayland)
- [x] The Agent's click, typing, drag and native select work in a Space that has not got the focus, in each display mode
- [ ] A Person who types in another window of the same browser, and in another program, loses no key while the Agent clicks: tested on openbox and on Wayland
- [x] Where one display mode cannot do both, the ticket says so, and the documents tell the Person
- [x] The Technical specification describes the behaviour

## What was measured

Chromium 161 on Linux arm64. The Person's keys came from the display server (XTEST, or a keyboard of mutter), about 25 a second in the probe. The other program was a second browser with its own profile. The Agent clicked, typed, dragged in both ways, chose in a select, and opened a select and used its list.

| Display | Without the request | The Person's focus without the request |
| --- | --- | --- |
| Headless | Nothing failed | Nothing to lose |
| Xvfb, openbox | Only native (HTML5) drags failed: 18 of 25 on openbox did not start, and the tool reported success | Lost at the first press, in the same browser and in another program |
| Wayland | Nothing failed | Lost at the first press in the same browser; kept in another program |

In every mode the page had `document.hasFocus()`, focus events and `visible`, which focus emulation gives it, and 43 to 62 frames a second. Except for Wayland with another program, the press had brought the Space to the front by then, so these are not the frame rates of a covered window. For a covered one `person-focus` only proves that a frame comes.

**So the request was not the main cause.** Chrome itself gives its window the focus at each mouse press and touch start (`ContentsWebView::DidGetUserInteraction` in its source, Linux only). It is in the last releases of 150 and later and not in 149. The source has no exception for input from the debugger. Focus emulation, a pen or touch pointer, and `focus-new-windows strict` did not stop it.

**Why the request existed:** it came with the focus guard (91e20b9); the specification gave the reason for X11. A window that comes to the front under the pointer gets its real position, and in the middle of a press Chrome then does not start a native drag. The old request failed too when the Space had lost the focus since: 4 of 25.

## What changed

- The request before each press is gone. Before a press the extension notes which browser window has the focus, and returns it when the press takes it (`keepFocusThroughPress` in `focus-client.ts`).
- On X11 a drag gets the focus before its press and returns it after the release: 25 of 25 native drags on openbox.
- The browser tests on X11 now tell the Broker that they are on X11. Before, this code never ran there.

## What is still lost

- **Same browser:** the focus is away for about 25 ms at each press, longer for a drag on X11. In the test, with about 10 letters a second, 10 to 13 letters were lost on openbox, 12 on Xvfb and 3 to 4 on Wayland, over 10 actions. They did not reach the Agent's page.
- **Another program on X11:** everything typed after the first press, until the Person goes back. An extension cannot see or return that focus.
- **Another program on Wayland:** nothing.

Tests: `person-focus` (e2e) and `focus-guard` (unit). `person-focus` failed before the change on openbox: the focus did not come back after the first click. The first failure on Wayland was a key that mutter dropped, so there the red result comes from the probe.

## Review

By the author only, on both axes, because Codex had no credits. No independent reviewer has read any of this change.

## Test runs

On 876e72d: all 44 e2e files headless, and 16 input and window files each on openbox and on Wayland (mutter). All passed except one test in `iframes` on openbox. There a simulated Person dragged through the debugger in a Space whose focus had gone back to their own window. It failed 4 of 4 times. A real X11 pointer made the same drag in an unfocused Space 8 of 8 times, so the test now lets the Person go to the Space first; its assertions are the same. With that, the last code commit, `iframes` passed on openbox, Wayland and headless; the other files were not run again. All 708 unit tests except `check-g0` passed.

Not run: `check-g0`, the rest of the e2e files on openbox and Wayland, macOS, Google Chrome, Brave, Chrome 149 or earlier, GNOME Shell, and hosted CI.

## Decisions for the owner to review

- **The focus is returned, not kept.** The third box asks for no lost key, which no way was found to reach in the same browser with Chrome 150 or later. Alternative: leave the Space in front after the first press. To undo: remove the call in `input-gate.ts`.
- **The window can flicker** at each press in a Space, because it comes forward and goes back.
- **X11 with another program stays as it is.** The Broker could return the focus with an X11 client of its own; that is new code for one platform. Refusing the Agent's presses while the Person is elsewhere would protect every key, but would stop the Agent on X11. The README names the limit, and the specification names the headless isolated browser as the way out.
- **A drag on X11 still asks for the focus,** also with Chrome 149 or earlier, which would not take it by itself.
