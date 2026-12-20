# 01: Shared protocol, control state machine and executor

**What to build:** The wire types, error codes and protocol version 2 in one dependency-free shared module, the pure control `transition` and `gate` functions with the `shieldActive` and `agentHolds` predicates, and the per-Space FIFO executor. Rules and messages follow the Technical specification verbatim, including `HUMAN_ASSIGN` and `AGENT_RECONNECTED`.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Unit files `control` and `executor` pass
- [x] Shared modules import nothing at runtime
- [x] Executor: arrival order, pause wait and timeout, `cancelQueued`, `exclusive`, 45 s default deadline clamped to 1–300 s, bypass list
- [x] Typecheck passes
