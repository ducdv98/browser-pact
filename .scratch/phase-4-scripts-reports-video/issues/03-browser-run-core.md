# 03: browser_run core

**What to build:** An Agent runs a script file or inline script (with `args`) in a child Node process under the permission model with empty environment and no IPC. Every script API call goes through the existing engine paths. Includes script file rules, null-target `BAD_REQUEST`, ordered calls, catchable errors, un-awaited calls still run, JSON value crossing, logs limits, result shape with trail, and `TIMEOUT`, `STEP_LIMIT` and `SCRIPT_ERROR`.

**Blocked by:** 01

**Status:** resolved

- [ ] A multi-step script on the test site returns its result with correct step count and trail
- [ ] File rules refuse bad paths, extensions, sizes and non-regular files
- [ ] Timeout, step limit and out-of-memory give the specified codes
- [ ] `run-sandbox` unit tests for no file, network or child-process access and limits pass; `check:tool-schemas` stays green
