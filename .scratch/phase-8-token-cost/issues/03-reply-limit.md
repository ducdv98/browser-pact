# Limit replies and save the full result to a file

Status: resolved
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

2026-12-27, design:

- The limit covers all text blocks of one reply together, and is applied where the reply leaves the server, so calls made by a `browser_run` script are not affected.
- The first block that does not fit is cut at a line end, unless that would lose more than half of the preview. A receipt stays whole when the snapshot after it is what is too long.
- The saved file holds the full text. JSON in it is indented, so that the Agent can search it line by line.
- The file is named `reply-<time>-<random>` in `captures`. Files with that prefix older than 7 days are deleted when the server starts and when it saves one.
- If saving fails, the reply is still cut and says that the full result could not be saved.
- `maxChars` is an integer from 1,000 to 100,000 and is never passed on to the browser.
- The server instructions are already at their maximum length, so they do not change: the notice in the reply and the parameter explain the limit.
