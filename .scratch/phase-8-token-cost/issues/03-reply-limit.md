# Limit replies and save the full result to a file

Status: ready-for-agent
Blocked by: 01

## What

As `docs/adr/0001-oversized-replies-are-saved-to-a-file.md` says. Settle the default and the hard maximum from the baseline and write them here before building.

## Acceptance

- No text result of any tool, errors and late notes included, exceeds the limit.
- The saved file holds the full result, masked as the reply is, with mode 0600.
- The reply holds the beginning, the path and the size left out.
- A call can raise the limit up to the hard maximum.
- A `browser_run` script reads complete data.
- Saved results older than 7 days are deleted; screenshots and traces are kept.
- Recorded sizes, tool descriptions and Technical specification are updated.

## Comments

2026-12-27, decided from the baseline: default 20,000 characters, hard maximum 100,000. Baseline replies ran from 46,000 (snapshots) to 139,000 (200 console warnings). The parameter is `maxChars`, only on the tools whose results can be large (snapshot, evaluate, cdp, network, console, events, run), to keep the tool list small. Snapshots keep `maxLines` as well.
