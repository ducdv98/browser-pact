# Token cost

Status: ready-for-agent

## Problem

A tool that fills the Agent's context is expensive to use. Snapshots run to 1,500 lines, several tools return results of any size, and nothing measures what a task costs.

## Decisions (owner, 2026-12-27)

- **Goal:** fewer total tokens per task. Single results that flood the context are fixed first.
- **Targets:** Claude Code and Codex, on large pages of the kind found in real web apps.
- **Measurement:** a scripted set of scenarios in CI records the characters of each reply and of the tool definitions, and fails when one grows. An Agent run, by hand, gives tokens per task before and after. The baseline comes before any change.
- **Reply limit:** one default for all text results, about 20,000 characters, confirmed against the baseline. A call may raise it up to a hard maximum.
- **Oversized results:** see `docs/adr/0001-oversized-replies-are-saved-to-a-file.md`. Screenshots and traces are kept as before.
- **Snapshots:** denser (long runs of similar rows or items collapsed, long `href`s shortened, redundant text dropped). Collapsed content stays reachable with `root` or a higher limit. No changes-only snapshots.
- **JSON results:** no indentation.
- **Later, in 1.1:** shorter tool descriptions and server instructions.

## Acceptance

- The Agent benchmark still completes 10/10 checkpoints.
- Every shortened result says what was left out and how to get it.
- Unit and end-to-end tests pass. No test is skipped or deleted.
- The Technical specification says what was built.

## Out of scope

Screenshot image size, new tools, changes-only snapshots.
