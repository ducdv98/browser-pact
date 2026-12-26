# 44: The speed targets and the hosted machine agree

**What to build:** The scripted benchmark passes on the machine that counts for the gate, because the product is faster, the targets are other ones, or the machine is another one. The owner chooses.

**Blocked by:** None. It blocks 18 (Publish release candidate v0.9.0).

**Status:** ready-for-human

**Where it comes from:** the three benchmark runs of ticket 08 on c5c37ab, hosted `ubuntu-24.04` x64, Chrome 159, 2026-12-26.

- [ ] The owner has chosen between the options below
- [ ] A dispatch with `run=benchmark` is green on the commit of the release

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
