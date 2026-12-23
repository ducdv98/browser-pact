# 03: Phase 2 follow-ups: permits, deadlines, routing and races

**What to build:** A Person's input is never left blocked, and an Agent is told the truth when its input was cut short. Check each item under "Permit and deadline lifecycle" and "Input routing and races" in the Phase 2 spec against the current code, give it a verdict, and fix those still open.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Each item has one verdict in the Phase 2 spec: fixed (with the test that proves it), open and now fixed, or not applicable (with the reason)
- [x] A document that got a permit request is revoked and restored even if its acknowledgement timed out
- [x] A timeout after part of the input went out is reported as `INPUT_INTERRUPTED`
- [x] A missing revoke report during a button race counts as an unconfirmed click
- [x] The cross-site drag rule is enforced where the extension dispatches input
- [ ] Each fix starts with a failing test at the highest existing seam
- [x] The input-isolation test still passes: none of more than 10,000 Person clicks land and all 60 Agent keystrokes do

**Note:** Changes the same input code as ticket 04. Do the two one after the other.

**Evidence:** the verdict and the test for each item are in the Phase 2 spec under "Follow-up items". For the boxes:

| Box | Test |
| --- | --- |
| Revoked and restored after a late acknowledgement | `input-deadline`: "a page that answers only after the deadline gets its shield back" and "a permit whose acknowledgement got lost is revoked before the button is let go" |
| Timeout after part of the input | `take-over`: "input that Chrome never answers does not hold up the next action"; `broker-client`: "allows the pause timeout reply to input.batch to arrive after the ordinary Broker deadline" |
| Missing revoke report | `human-input-race`: "a click is unconfirmed when a Person button raced it and the page does not report back" |
| Cross-site drags | `iframes`: "the extension refuses a drag into or out of a cross-site iframe that reaches it" |
| Input isolation | `acceptance`: the 120-event typing burst against 10,001 Person clicks |

**The open box:** most fixes started with a failing test, but not all. See the first decision below.

**Three tests that failed on the way, and why:**

- `take-over` "cleanup after Take over does not open the input gate of the next action" failed on this branch and on the commit before it. The drawing of the agent field without WebGL (ticket 24) was the cause: a move took 167 to 203 ms, and 24 to 33 ms with the drawing off, so 40 moves did not fit in the 5 s of the test. The gate opened and closed in the right order each time. With the drawing on it passed 1 of 5 runs, with it off 5 of 5.
- `input-deadline` "a late step that the deadline leaves no time to send again still counts as dispatched": the step alone takes 1.6 s of the 2 s that the test waits for a reply, and the debugger was attached in the same 2 s. The debugger is now attached before.
- `input-deadline` "an action that ends right after its native drop does not leave the button held" had two causes. With the drawing on, the drag could miss its 1.5 s deadline, so the card did not drop. With it off, the test still failed 3 of 5 times: it read the page's `:active`, which Chrome clears at the end of a drag and may not set again. The test now looks at what was sent to Chrome. The button was released in all 6 runs that were traced.

After ticket 24 was merged, each of the three passed 12 of 12 runs, three files at a time, at a load of 6 to 10.

**The defects left by ticket 01:**

- A mouse press that Chrome never answers now gives `INPUT_INTERRUPTED` with the dispatched count. The queue still ends the action 3 s after its deadline. The MCP server also gave up on a batch that waited in the queue, or behind a Pause, and said `TIMEOUT` while the input could still go out later. It now waits for the queue as it does for other commands.
- An action that ends early releases a held button or touch, also right after a native drop (`input-deadline`: "an action that ends right after its native drop does not leave the button held"). After Take over the debugger is gone and nothing can be sent. Checked in Chrome: it forgets the button at the Person's next mouse move, and their click works.

## Decisions for the owner to review

- **The ticket is closed with one box open.** "Each fix starts with a failing test" cannot become true afterwards. The lead decided that it does not block closing. Alternative: leave the ticket open for good. Undo: set the status back. The exceptions:
  - The unused claim map was only removed, so it has no test.
  - Three fixes got their test later. Each test was then run without its fix and failed for the right reason: `input-deadline` "a permit whose acknowledgement got lost is revoked before the button is let go" and "the native gate opens again when Chrome never answered the command that closed it"; `human-input-race` "a silent document of the press is noticed also when another document got the release".
- **A permit has a start.** Input that Chrome took before the permit (more than 0.2 ms, the rounding of the clocks) is refused. A `timestamp` in a raw `Input.*` command is dropped, because the page judges an event by its time. Alternative: accept the small gap. Undo: `inTime` in `overlay-gate.ts`.
- **A permit admits one kind of step.** A press permit takes only the press, of that button, once; the same for a release and a key. A touch permit takes no mouse. Alternative: coordinates and key only, as before, which let a Person's release or right click at the Agent's point through. Undo: `matches` in `overlay-gate.ts`.
- **A button held over another document gives both documents a permit.** Chrome alone decides which one gets the input. Alternative: only the document of the press, as the specification said; the release was then lost. Undo: `under` in `input-gate.ts`.
- **The page is not told about a release made in cleanup.** Chrome lets go of the button, but the shield keeps the event from the page, as before. A control that follows the pointer sees the button up at the next move. Alternative: a cleanup permit, as the timing table of the specification suggests, which could complete a click or a drop that the Agent was told did not finish. The specification no longer lists that permit, and its unused constant is gone. To change it: give `letGo` in `input-gate.ts` a permit.
- **`browser_drag` centres a drop target that is within 25 px of the top or bottom edge.** Chrome scrolls a page under a drag there, and the target moved away before the drop. The old click point was off by the iframe's border, which hid this. Undo: `dropTarget` in `page-scripts.ts`.
- **The Input gate section of the Technical specification now says the above.** Undo with the commits.

**Also seen, not changed:**

- The MCP server waits for a batch 120 s longer than its own budget, as for every command that can wait behind a Pause. A single earlier command with a deadline above that could still outlast it.
- If a cross-site iframe is replaced in the few milliseconds between its permit and a key, the key is dropped and counts as sent. This looks the same as a key that itself makes the frame navigate.
- `Input.synthesizeTapGesture`, sent raw, touches the page but makes no click, unless its source is the mouse. A raw `touchStart` and `touchEnd` do click.
- A `TIMEOUT` in a later batch of one tool call (`browser_type` clicks first) says that nothing was dispatched, which is true only of that batch. Wording over several batches is in ticket 04.
- If a Person uses a mouse button between two raw one-command bursts while the Agent holds a button, and the page does not report on the later release, the release counts as done.
