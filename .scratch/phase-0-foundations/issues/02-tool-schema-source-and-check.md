# 02: Tool schema source and the schema check

**What to build:** The 41 MCP tool input schemas and the agent instructions live in one source module. A check compares that source with the Technical specification (MCP tools section and Agent instructions) and fails CI, naming the tool and parameter, whenever a tool name, parameter name, type, default, minimum, maximum, enum or required flag differs, or the agent instructions differ by one character. Tool descriptions say the same things as the Behaviour column but are not compared word for word.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "Tool schema source and check").

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] One module defines all 41 tools (name, zod 4 input schema, description); snapshotOpts and actionOpts are defined once and reused
- [ ] The agent instructions text is defined once in the same source
- [ ] The check reads the Technical specification and compares it with the source converted to JSON Schema by zod 4
- [ ] The check exits non-zero and prints every difference with its tool and parameter
- [ ] Fixture unit tests: an exact match passes; a missing tool, an extra tool, a wrong default, a wrong limit, a wrong required flag and one changed character in the agent instructions each fail with a message naming what differs
- [ ] Length limits account for zod counting code points, not UTF-16 units
- [ ] The real check passes against the real Technical specification
- [ ] The check runs on every pull request
