# 10: Control: Shield, Dock, Take over, Pause, Stop, Give back

Status: ready-for-agent
Category: enhancement
Blocked by: 01, 08
Spec: [../spec.md](../spec.md)

## What to build

The Person's controls in Firefox, with the Shield blocking input between Agent actions: Dock, shortcuts, toolbar, `space_claim`, `space_release`, `space_handoff`, `space_resume`, `space_wait_for_control`, `space_status`, `space_mark_error`.

## Acceptance

- The control tests pass against Firefox: Take over and Stop refuse and cancel Agent commands, Pause holds them, only the Person ends a Take over.
- While the Agent drives, real clicks, keys, scrolling and drags change nothing on the page, iframes included.
- If the holder or extension is lost, the Shield comes down.
