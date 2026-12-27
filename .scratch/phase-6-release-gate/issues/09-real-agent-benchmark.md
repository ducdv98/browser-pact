# 09: Real-Agent benchmark

**What to build:** A maintainer starts a real Claude Agent that does the quiz through the MCP server, and the quiz site decides whether it reached all 10 checkpoints.

**Blocked by:** 07 (Quiz site and scripted benchmark)

**Status:** ready-for-human (the runner and the hosted workflow are done; a run needs a token of the owner's Claude subscription)

- [ ] Claude Code runs without interaction, with only the browser-pact MCP server and a fixed prompt
- [x] The verdict comes from the quiz site's record, never from what the Agent says (`tests/e2e/agent-benchmark.test.ts`: an Agent that claims success after one round fails; one that reaches all 10 and says it could not is judged on its speed alone)
- [ ] The run stops at a hard limit on time and on cost
- [ ] The exact model ID, wall time, turns and cost are recorded as evidence
- [ ] Wall time is judged against the 41 to 56 s target with the 20% rule
- [x] It starts only by hand or manual dispatch, never on a pull request or nightly (only `agent-benchmark.yml` starts it, by hand and on `main`, and the runner refuses every other GitHub event: `tests/unit/agent-benchmark.test.ts`)
- [x] The transcript of a failed run is kept locally and is not committed (`bench/transcripts/`, ignored by git; both test files)

**Note:** Needs a model credential from the owner. Use the current Sonnet model.

**State on 2026-12-23:** built and tested with a fake `claude` (`tests/e2e/fake-claude.ts`) that plays the Agent through the real MCP server, Broker and browser. No real Agent was started, so the four open boxes wait for the owner's run. What the tests prove of them is under `## What is proven without a real run`.

## Use

    npm run build && ANTHROPIC_API_KEY=... node bench/agent.ts

It writes `evidence/benchmark-agent.json` and exits 0 only for a pass: the run finished, 10 of 10 checkpoints, wall time at most 67.2 s (56 s and 20%). Wall time runs from the start of the command to its exit. `--max-seconds` (180) and `--max-usd` (1) are the limits; `--out DIR` writes the evidence elsewhere, `--transcripts DIR` the transcript. `--claude FILE` starts another command, for the tests, and must have `--out`, so that it cannot write gate evidence.

## Flags and settings relied on

Checked on 2026-12-23 against `claude --help` of 2.1.357 and https://code.claude.com/docs/en/ (`cli-reference`, `headless`, `env-vars`, `agent-sdk/typescript`, `agent-sdk/agent-loop`, `agent-sdk/cost-tracking`, `mcp`).

| Flag or variable | Why |
| --- | --- |
| `-p`, `--output-format stream-json --verbose --include-partial-messages` | No interaction; one JSON message per line. The partial messages carry the real output tokens; the whole messages have only a placeholder |
| `--model claude-sonnet-5-6` | The current Sonnet model. No fallback model is given |
| `--bare` | No hooks, skills, plugins, MCP discovery, memory or `CLAUDE.md`. Reads only `ANTHROPIC_API_KEY`, never the login of the machine |
| `--restricted` | Bare mode still reads settings files; this ignores those of user, project and folder |
| `--strict-mcp-config --mcp-config FILE` | Only the browser-pact server |
| `--tools ""` | No built-in tool. The documents name one exception, `EndConversation`, which stays while MCP tools are left and only ends the conversation |
| `--allowedTools "mcp__browser-pact__*" --permission-mode dontAsk` | Our tools run without a question; anything else is denied |
| `--disable-slash-commands --no-chrome --no-session-persistence` | No skills, no Chrome integration, no saved session |
| `--max-budget-usd 0.75 --max-turns 80` | See `## Limits` |
| `CLAUDE_CONFIG_DIR`, `HOME`, the working folder | New empty folders for each run. The rest of the person's environment is not passed on, apart from `PATH` and `LANG` |
| `CLAUDE_CODE_MCP_ALLOWLIST_ENV=1` | The MCP server does not get the credential |
| `ENABLE_TOOL_SEARCH=false` | Our tools are loaded at the start; tool search would need a built-in tool |
| `FORCE_PROMPT_CACHING_5M=1`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS=8192`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | Keep the cost small and the size of one response bounded |

The runner does not trust the flags alone. The first message of the command lists its tools, MCP servers and plugins; if anything but browser-pact is there, or a hook reports itself, the run is stopped and fails (`wrong setup`). Settings that an administrator installs on the machine (managed settings) cannot be turned off by any flag; their tools, servers and plugins would be seen, but not every hook.

## Limits

**Time is hard.** After 180 s the Agent gets SIGTERM and, 1 s later, SIGKILL.

**Cost is not fully guaranteed.** `--max-budget-usd` compares the command's own estimate with the cap after each response, so the response that crosses the cap is still paid. The estimate can differ from the bill. The runner adds:

- The command gets 75% of the limit ($0.75 of $1) as its budget, which leaves $0.25 for the last response. That is enough while the context stays under about 65,000 tokens (8,192 output tokens for $0.08, 65,000 tokens written to the cache for $0.16). About 15,000 to 65,000 are expected.
- It adds up the token counts of each response itself, at the official prices, and stops the Agent at $1, if the command does not stop itself.
- At most 80 turns, 8,192 output tokens per response and 180 s.
- A reported cost of $1 or more stops and fails the run.

One response that was already on its way when the Agent is stopped can still be billed. In theory it could hold the whole context window (1 million tokens, $2.50). The only limit that Anthropic enforces is a monthly spend limit on the workspace of the key (Claude Console, Spend limits).

**No process is left.** The Agent, its MCP server and their helpers are ended after every run, also those that left the process group. (On macOS, a helper that leaves the group and loses its parent within half a second, and does not name the run's folder, could be missed. On Linux its environment gives it away.) SIGTERM, SIGINT and SIGHUP to the runner stop the Agent first and then the browser and the Broker. The runner cannot catch SIGKILL. For that a small guard process waits on a pipe from the runner; when the runner is gone, it ends the Agent and its helpers at once. The browser and the Broker end by themselves when their pipe closes. Only temporary folders stay, without the credential in any file that the runner writes. If the guard is killed as well, the budget and the turn limit of the command still hold, but not the time limit. A runner whose parent alone is killed goes on, at most to its time limit.

## What is proven without a real run

By `tests/e2e/agent-benchmark.test.ts` with the fake command: the arguments and environment above; the MCP server works with that configuration; the time limit with an Agent that ignores SIGTERM; the cost limit, both when the command stops itself and when it does not; a crash, malformed output, another tool, another model; no process left after each of them and after each signal; the credential in no output, evidence, transcript or argument; the evidence fields.

Not proven: that the real command accepts these flags together and starts with only our tools, that its messages have the documented format, and every real figure.

## Decisions for the owner to review

- **An API key, not the login of the machine.** `--bare` accepts only `ANTHROPIC_API_KEY`. It is the mode that the documents recommend for scripts, and it keeps the person's setup out. Alternative: `CLAUDE_CODE_OAUTH_TOKEN` with `--safe-mode`, which draws on a subscription but leaves more switched on. Undo: the arguments and environment in `bench/claude-code.ts`.
- **The gate does not ask for the model, turns or cost.** `check:g6` judges the wall time and the checkpoints; the other fields are recorded, but evidence without them would pass. `scripts/g6-checks.ts` was left alone because ticket 08 is changing its tests.
- **The model's default effort** (`medium` for this model), as a user would have it. `--effort low` may be faster and cheaper, but measures something else.
- **Tools are loaded at the start.** A normal session finds them by tool search, which needs a built-in tool.
- **A run that hits a limit or crashes writes evidence with the verdict fail** and an `outcome`. When the command reports no cost, the field is `costAtLeastUsd`. A run that a person interrupts writes none.
- **The prompt asks to use the page as a person does.** The quiz site cannot tell a click from a request that a script on the page sends, so look for `browser_evaluate` and `browser_run` in the transcript. For this reason a successful run keeps its transcript too, in the same ignored folder.

## Left for the owner

1. Create an API key in the Claude Console, best in its own workspace with a small monthly spend limit (for example $5).
2. Run, from a clean checkout, without putting the key in the shell history:

       npm ci && npm run build
       read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
       node bench/agent.ts
       unset ANTHROPIC_API_KEY

   Set `E2E_CHROME_BIN` when Chrome is not in its usual place. Limits: 180 s and $1, as above.
3. **Expected cost: $0.10 to $0.60 for each run.** This is an estimate, not a measurement. Prices of Claude Sonnet 5.6 (https://platform.claude.com/docs/en/about-claude/pricing, 2026-12-23), per million tokens: input $2, cache write $2.50, cache read $0.10, output $10. The 41 tool definitions are 28,000 characters; with the instructions and system prompt that is about 13,000 to 14,000 tokens.

   | | Turns | First cache write | Later cache writes | Cache reads | Output | Total |
   | --- | --- | --- | --- | --- | --- | --- |
   | Low | 22, 300 new tokens each | $0.03 | $0.02 | 0.36 million, $0.04 | 2,600, $0.03 | about $0.11 |
   | High | 60, 800 new tokens each | $0.04 | $0.12 | 2.3 million, $0.23 | 18,000, $0.18 | about $0.56 |

4. **A run by hand on another machine is not gate evidence.** `check:g6` accepts `benchmark-agent` only from the hosted `ubuntu24 x64` runner with the pinned Chrome. The workflow "Agent benchmark" does that. It has never run. After the merge to `main`:

   1. In the repository settings, under Environments, create `agent-benchmark`, best with yourself as required reviewer, and add the key there as the secret `ANTHROPIC_API_KEY`.
   2. Under Actions, choose Agent benchmark, then Run workflow on `main`.
   3. Download `benchmark-agent-evidence-1` from the run, read it, and commit the file as `evidence/benchmark-agent.json`.

   The transcript is not kept there, because artifacts of a public repository are public. If the run fails, make one by hand as above and read its transcript. The workflow installs Claude Code 2.1.357, whose flags were checked.

## Comments

### 2026-12-23: the Agent instructions are longer than Claude Code reads

`agentInstructions` in `mcp/tool-schemas.ts` has 4,949 characters. The Claude Code documents (`mcp`, "For MCP server authors") say that server instructions are cut after 4,096 characters. The end is lost: part of the rule for `INPUT_BLOCKED`, reports, recordings, `browser_cdp`, and closing the Space when finished. This affects every Claude Code user, not only the benchmark. It was not changed here, because the Technical specification says that the instructions ship word for word. It needs its own ticket.

### 2026-12-23: review

Codex reviewed the first version on both axes. Fixed: the guard now starts before the Agent; a helper that leaves its group just before the Agent ends is found; a cost that only the result shows stops the Agent; cleanup time no longer counts towards the time limit; the model and version are cleaned of the credential like the transcript; a run without a model ID cannot pass; the result is saved before the browser stops, so a failed teardown does not lose it; relative `--claude` paths; a test that could wait forever. Not changed:

- *Pieces of the key spread over several messages would stay in the transcript.* The model never gets the key, and neither does the MCP server, so it cannot write it.
- *A link to `evidence/` as `--out` gets around the refusal.* The refusal prevents a mistake. Whoever wants false evidence can write the file by hand.

### 2026-12-27: the run uses the owner's subscription

The owner does not want to pay for API use. The runner now takes `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) and the workflow takes it from the secret of the same name. This replaces the API key in all sections above.

- `--bare` is gone: it does not read this token. `--safe-mode` cannot replace it: it also turns off the MCP server of `--mcp-config`.
- What keeps the person's setup out: new `HOME`, config and working folders, `--restricted`, `--strict-mcp-config`, and the check of the first message.
- Claude Code 2.1.357 then lists its own built-in plugins (`*@builtin`). The runner accepts those and refuses any other. Checked with the real command and a made-up token: the 41 browser tools and no other, one MCP server.
- `--max-usd` and the reported cost are estimates at API prices; a subscription is not billed by them.

