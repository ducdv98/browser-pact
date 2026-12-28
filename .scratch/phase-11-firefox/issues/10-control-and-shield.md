# 10: Control: Shield, Dock, Take over, Pause, Stop, Give back

Status: done
Category: enhancement
Blocked by: 01, 08
Spec: [../spec.md](../spec.md)

## What to build

The Person's controls in Firefox, with the Shield blocking input between Agent actions: Dock, shortcuts, toolbar, `space_claim`, `space_release`, `space_handoff`, `space_resume`, `space_wait_for_control`, `space_status`, `space_mark_error`.

## Acceptance

- The control tests pass against Firefox: Take over and Stop refuse and cancel Agent commands, Pause holds them, only the Person ends a Take over.
- While the Agent drives, real clicks, keys, scrolling and drags change nothing on the page, iframes included.
- If the holder or extension is lost, the Shield comes down.

## Comments

2026-12-28: Built and merged. Typecheck, build, 301 unit tests, 32 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI.

- Shortcuts are `Alt+Shift+K` (take over / give back) and `Alt+Shift+O` (Overview), because `Alt+Shift+E` and `Alt+Shift+S` open Firefox menus. The owner may want other keys.
- Overview actions such as Stop and Assign, and hand-off notifications, are not built in Firefox yet. The badge was not observed.
- The Broker now waits 1 s for a refusal of a navigation that does not wait for the load, then continues: Firefox can leave such a command unanswered.
- Review fixes were checked by tests and a read of the main diffs, not by a second review.
- Not covered: browser toolbar, menus and shortcuts, `Shift`+right click, pages that run no extension scripts. A tab showing a dialog can delay the extension connecting. Untried: Wayland, touch, real hardware, IBus-style input methods.
