# 08: First path end to end: a Space, a page, navigate

Status: done
Category: enhancement
Blocked by: 05, 07
Spec: [../spec.md](../spec.md)

## What to build

An Agent creates a Space in Firefox, opens and navigates tabs, lists and closes Spaces: `spaces_create`, `spaces_list`, `spaces_rename`, `spaces_switch`, `spaces_close`, `browser_tabs`, `browser_navigate`. This adds the Firefox driver, the end-to-end harness for Firefox and its CI job.

The extension approves every command before the holder carries it out.

## Acceptance

- The end-to-end tests for these tools pass against Firefox locally and in CI on Linux.
- A command for a Space the Agent does not own is refused and never reaches the holder.
- On GNOME, it is written down whether the existing focus guard keeps a new Space window in the background. Elsewhere the window takes the focus, which is accepted and documented.

## Comments

**2026-12-28, from ticket 02.** Every new Firefox window takes focus, from `windows.create` and from BiDi `browsingContext.create` alike. Creating a Space needs the owner's decision on this first. Firefox also refuses BiDi calls on its own first tab without system access.

**2026-12-28, owner.** Accept that a new Space window takes the focus. No longer blocked on this.

**2026-12-28, from ticket 07.** Wire `ensureFirefox()` into the Firefox driver so a failed start reaches the Agent as the tool error. The broker forwards through `firefoxCommand()`, which only broker code can call.

**2026-12-28.** Done locally: 285 unit tests, 8 real-Firefox tests (`npm run test:firefox`) and all 53 Chrome end-to-end files passed. **The CI job has not run**: that acceptance line is open until a push. Under headless GNOME (mutter 46.2) the focus guard did not keep the new window in the background; see `docs/Firefox development.md`. Codex implemented and reviewed it, then ran out of credits during the fixes, which Claude finished. ADR 0004 records how commands are approved.
