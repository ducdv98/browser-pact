# 29: Pause goes on at Resume, and Take over is always told as such

**What to build:** An action that the Person pauses continues at Resume, as the Technical specification says, and the Agent gets `USER_IN_CONTROL` whenever the Person took over.

**Blocked by:** 23 (One click on the Dock works while the Agent types), 25 (Tool calls do not wait longer than they need)

**Status:** ready-for-agent

**What is known:** Found by ticket 11.

- [ ] `browser_type` and the other input tools that are paused in the middle go on at Resume and finish; nothing is typed or clicked twice or lost. Today they end at once with `USER_IN_CONTROL` ("The Person took control of this Space"), because `watchControl` in `mcp/engine.ts` lets a pause pass only inside `browser_run`
- [ ] A pause longer than two minutes gives the Agent the answer that the specification describes, and says what was already sent
- [ ] Take over and Stop during a pause still end the action
- [ ] Take over while the Agent looks up an element gives `USER_IN_CONTROL`, not `ELEMENT_NOT_FOUND` (`resolve` in `mcp/engine.ts`)
- [ ] Each fix starts with a failing test at the highest existing seam
