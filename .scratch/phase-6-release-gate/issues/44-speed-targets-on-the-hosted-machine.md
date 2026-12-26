# 44: The speed targets and the hosted machine agree

**What to build:** The scripted benchmark passes on the machine that counts for the gate, because the product is faster, the targets are other ones, or the machine is another one. The owner chooses.

**Blocked by:** None. It blocks 18 (Publish release candidate v0.9.0).

**Status:** resolved (the owner chose other targets, and the hosted benchmark meets them)

**Where it comes from:** the three benchmark runs of ticket 08 on c5c37ab, hosted `ubuntu-24.04` x64, Chrome 159, 2026-12-26.

- [x] The owner has chosen between the options below (2026-12-26: other targets, see the last section)
- [x] A dispatch with `run=benchmark` is green (51972096314 on b275e1c, the first run with the new targets). The commit that is tagged needs its own run if code changed since: ticket 19

## Figures

Medians in ms. The limit is the target plus 20%.

| Measure | 51884848272 | 51885078625 | 51885296878 | Limit | Met | Largest over smallest |
| --- | --- | --- | --- | --- | --- | --- |
| Overhead | 0.583 | 0.798 | 0.793 | 0.6 | 1 of 3 | 37% |
| Click | 44.8 | 53.6 | 61.5 | 30 | never | 37% |
| Navigating click | 86.1 | 110.1 | 114.2 | 68.4 | never | 33% |
| Wait | 60.6 | 64.1 | 65.2 | 87.6 | always | 8% |
| Snapshot | 9.0 | 12.2 | 14.6 | 14.4 | 2 of 3 | 63% |
| Type | 47.3 | 62.4 | 57.8 | 25.2 | never | 32% |
| Screenshot | 83.3 | 83.4 | 83.3 | 90 | always | 0.1% |
| Whole task | 1928 | 2351 | 2436 | 1740 | never | 26% |

Two separate findings:

1. **The machine is not steady.** Six of the eight measures differ by more than 10% between runs of the same commit. Ticket 08 leaves the choice of another machine to the owner.
2. **Click, navigating click, type and the whole task miss in every run,** also in the fastest one. Another machine alone most likely does not help: they miss on the development machine too (ticket 25).

Ticket 25 has taken the fixed pauses out. What is left of a click is mostly the input gate: three steps, each with its own permit, opening and closing, and the mouse move waits for a frame.

## Options

- **Change the targets to what a careful click costs, and count the best of several runs or a wider margin (recommended for v0.9.0).** A click of about 50 ms is not felt by an Agent, whose own thinking takes seconds. The gate keeps the Person's input apart from the Agent's, and is the part that was hardest to get right.
- **Make the gate faster:** one permit for the steps of one click, and no wait for a frame at the move. It touches the rules that keep the Person's input safe, needs all input-race tests again on every platform, and may still miss 30 ms.
- **Use a dedicated machine** for the benchmark. It settles only the first finding.

No target was changed.

## Decision of the owner (2026-12-26)

The targets change as below, and three runs no longer have to agree within 10%: one passing run on the release commit is enough, and the comparison only informs. The limit stays the target plus 20%.

Figures: the three runs above and six on 490fd52, whose shipped code is be00c4b (51970613869, 51970631722, 51970650453, 51970670289, 51970688584, 51970706961). Medians in ms.

| Measure | Fastest to slowest of nine runs | Old target | New target | New limit |
| --- | --- | --- | --- | --- |
| `overheadMs` | 0.4 to 0.8 | 0.5 | 0.75 | 0.9 |
| `clickMs` | 42 to 62 | 25 | 60 | 72 |
| `navigatingClickMs` | 85 to 114 | 57 | 110 | 132 |
| `waitMs` | 59 to 65 | 73 | 73 | 87.6 |
| `snapshotMs` | 8 to 15 | 12 | 14 | 16.8 |
| `typeMs` | 32 to 62 | 21 | 60 | 72 |
| `screenshotMs` | 67 to 83 | 75 | 75 | 90 |
| `taskMs` | 1916 to 2436 | 1450 | 2300 | 2760 |

The target of the real Agent (`wallTimeMs`, 56 s) stays. Known price: a click can become about half slower and still pass.

- [x] The Technical specification, the PRD, `scripts/g6-checks.ts` and the unit tests have the new targets
- [x] The 10% comparison no longer fails anything, and the documents say that it only informs
- [x] Ticket 25 and `for-the-owner.md` say so too

## Result (run 51972096314 on b275e1c, 2026-12-26)

Medians in ms. Every measure is within its limit; five are a little over the target itself.

| Measure | Median | Target | Limit |
| --- | --- | --- | --- |
| `overheadMs` | 0.752 | 0.75 | 0.9 |
| `clickMs` | 60.8 | 60 | 72 |
| `navigatingClickMs` | 112.3 | 110 | 132 |
| `waitMs` | 64.8 | 73 | 87.6 |
| `snapshotMs` | 13.1 | 14 | 16.8 |
| `typeMs` | 58.3 | 60 | 72 |
| `screenshotMs` | 83.3 | 75 | 90 |
| `taskMs` | 2417 | 2300 | 2760 |

Codex wrote the code and tests, and read the change for standards and for the ticket. Its findings were old figures left in the PRD, `spec.md` and ticket 08; they are corrected. Not changed: `benchmark:compare` judges older runs by today's targets.
