# browser-pact

browser-pact lets an AI agent drive the Chrome a person already uses, inside windows the agent owns, while the person can watch and take control back at any moment.

## Language

### Participants

**Person**:
The human at the keyboard who owns the browser and can always override an agent.
_Avoid_: human, user (in prose; `USER_CONTROL` and other code literals keep their names)

**Agent**:
One MCP server process acting for one agent session; the unit that owns Spaces and is refused or allowed.
_Avoid_: bot, client, session

**Agent client**:
The program that starts an Agent and calls its tools, such as Claude Code or Codex.
_Avoid_: agent (when the program itself is meant)

**Owner**:
The one Agent that holds a Space and may run commands in it.

### Spaces

**Space**:
A dedicated browser window for one agent task, owned by at most one Agent.
_Avoid_: session, workspace, window (when the Space is meant)

**Saved Space**:
A Space from an earlier browser run that waits, without a window, until it is restored, reclaimed or forgotten.
_Avoid_: dormant Space (only as a description of its state)

**Managed tab**:
A tab in a Space that the Agent may operate: opened by the Agent, opened from a managed tab, or adopted.

**Adopt**:
The Agent takes a tab the Person opened in its own Space so it can operate it, without ever being allowed to close it.

### Control

**Control state**:
Who drives a Space right now: the Agent, the Agent paused, the Person, or nobody because the Person stopped the task.

**Take over**:
The Person grabs control of a Space; only the Person can end it, by Give back or Assign.
_Avoid_: interrupt, override

**Hand-off**:
The Agent asks the Person to act in its Space (sign-in, CAPTCHA, a decision) and may resume afterwards.
_Avoid_: escalation, help request

**Give back**:
The Person returns control of a Space to its Owner.

**Give-back note**:
What the Person tells the Agent when returning control by Give back or Assign, optionally pointing at elements on the page.
_Avoid_: note (alone, which is part of a Repro report), comment, annotation

**Release**:
The Owner gives up a Space; its tabs stay open for the Person.

**Claim**:
An Agent takes a Space that is unowned, released, or whose Owner disconnected; never one the Person took over.

**Assign**:
The Person hands a Space to a chosen connected Agent from the overview.

**Stop**:
The Person ends the Agent's task in a Space; the Agent may claim it again only if the Person asks.

### What the Agent reads

**Snapshot**:
A text outline of what a page shows, with a ref on each element the Agent can act on.
_Avoid_: DOM dump, screenshot (which is an image)

**Receipt**:
The short account of what an action did to the page, returned with the action's result.
_Avoid_: action result (when the account itself is meant)

### Parts the Person sees

**Overview**:
The page listing every Space with live previews; the Person's control centre.

**Dock**:
The small control bar on every Space page with Take over, Pause, Resume, Stop and Give back.

**Shield**:
The invisible layer that blocks the Person's page input while the Agent drives.

**Input gate**:
The mechanism that blocks the Person's input during an Agent action and lets through exactly the Agent's events.

### Parts behind the scenes

**browser-pact profile**:
The separate Firefox profile that browser-pact opens for Agents.

**Session holder**:
The process that starts Firefox with the browser-pact profile and holds its WebDriver BiDi session.

**Broker**:
The local process that connects Agents to the browser extension and checks they are allowed to connect.
_Avoid_: bridge, host, daemon

**Repro report**:
A step-by-step bug report an Agent builds while reproducing a bug, keeping captured facts apart from the Agent's claims.
_Avoid_: bug report (for the exported file only)
