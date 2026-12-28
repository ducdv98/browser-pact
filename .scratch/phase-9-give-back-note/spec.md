# Give-back note

Status: ready-for-agent

## Problem

The Person can take control from an Agent and give it back, but cannot say anything while doing so. The Agent learns only that it has control again, and has to work out what the Person did or wants.

## Decisions (owner, 2026-12-28)

- **Direction:** enforced control (who drives a page is always clear and enforced, whatever the Agent) is the core claim. This is the first feature that builds on it, ahead of Windows support.
- **When:** on Give back (after Take over or a Hand-off) and on Assign. A note is never required. Give back stays one press; an empty draft sends nothing.
- **Where:** written in the side panel only. The page must not be able to read, write or forge it. The Dock already has a Side panel button.
- **Contents:** text, plus optional pointers to elements. A pointer is a ref plus a short description (kind, label, page address), so it still means something when the ref no longer works. Field values are never included.
- **Delivery:** once, with the Agent's next result for that Space. It cannot wake an Agent that has ended its turn. The side panel shows when a note is unread.
- **Lifetime:** unread notes are kept in order, also through Release, and reach whoever claims the Space next. Stop, closing the Space and a browser restart discard them.
- **Repro report:** a running report includes the note, marked as the Person's words.

## Defaults chosen while writing (change if wrong)

- At most 2,000 characters of text and 5 pointers in one note.
- If the Agent takes its own Hand-off back with `space_resume`, the draft stays a draft and nothing is sent.
- The Agent sees the note as its own block of the result, apart from anything taken from the page, so that page text cannot pass for a note.

## Acceptance

- Unit and end-to-end tests pass. No test is skipped, deleted or loosened.
- A page cannot read the draft or create a note, and page text that imitates a note is not presented as one.
- The Technical specification says what was built, including the server instructions.

## Out of scope

Drawing on screenshots, waking an idle Agent, approval before risky steps (its own design session), keeping notes across a browser restart.
