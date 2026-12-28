# Compare tokens per task before and after

Status: ready-for-human
Blocked by: 02, 03, 04

## What

Run the Agent benchmark by hand at commit 9509733 and after tickets 02 to 04, with Claude Code and with Codex, and record tokens, turns and checkpoints. It spends subscription usage, so the owner starts it. The quiz is small: add a large-page task if it does not show the difference.

## Comments

2026-12-27: `bench/agent.ts` prints cost and turns, not tokens, and runs Claude Code only. Token totals are in the `usage` of the final result line of the `output.jsonl` it keeps. A Codex comparison has to be run by hand.
