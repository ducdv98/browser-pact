# 08: First path end to end: a Space, a page, navigate

Status: ready-for-agent
Category: enhancement
Blocked by: 05, 07
Spec: [../spec.md](../spec.md)

## What to build

An Agent creates a Space in Firefox, opens and navigates tabs, lists and closes Spaces: `spaces_create`, `spaces_list`, `spaces_rename`, `spaces_switch`, `spaces_close`, `browser_tabs`, `browser_navigate`. This adds the Firefox driver, the end-to-end harness for Firefox and its CI job.

The extension approves every command before the holder carries it out.

## Acceptance

- The end-to-end tests for these tools pass against Firefox locally and in CI on Linux.
- A command for a Space the Agent does not own is refused and never reaches the holder.

## Comments

**2026-12-28, from ticket 02.** Every new Firefox window takes focus, from `windows.create` and from BiDi `browsingContext.create` alike. Creating a Space needs the owner's decision on this first. Firefox also refuses BiDi calls on its own first tab without system access.
