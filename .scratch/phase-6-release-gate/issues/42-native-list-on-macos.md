# 42: A click on a native list works on macOS

**What to build:** The Agent clicks a `<select>` on macOS and hears that the click worked, as on Linux.

**Blocked by:** None

**Status:** resolved

**Where it comes from:** hosted run 51713531061 on a4ea56c, `person-focus` on macOS and macOS Brave, twice each. It was the first time that this file ran on macOS.

- [x] The click is reported as done, and the page gets exactly one click (`results`, "a click on a native list opens it, and the page gets one click")
- [x] `results` and `person-focus` pass five times in a row on macOS and macOS Brave (six rounds each without a failure, in two halves of three: 51885653168 and 51885648224 on c5c37ab, and 51891445952 on cc38184)
- [x] A test fails without the fix; no test is skipped or loosened (`person-focus` expects the old value of the list on macOS, see the decision below)

## Cause

Seen in probe 51718146134, also without the extension's part: on macOS Chrome ends a press on a `<select>` itself while the system's list opens. The page gets `pointerup`, `mouseup` and `click` with the time of the press, and later the real release without a click. The gate took the first three for a Person's, kept them from the page, and reported "the click could not be confirmed". It now lets each of them in once, if it has exactly the time and the target of the Agent's press.

## Decisions for the owner to review

- **No key of the Agent reaches the open list on macOS.** The list belongs to the system. `person-focus` expected that ArrowDown and Enter choose an entry; on macOS it now expects the old value. `browser_select` works everywhere, and the instructions name it. Alternative: refuse a click on a `<select>` on macOS and name `browser_select`. Undo: the line with `darwin` in `person-focus.test.ts`.
