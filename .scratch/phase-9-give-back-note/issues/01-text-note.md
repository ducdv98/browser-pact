# Send a text note with Give back

Status: ready-for-agent

## What

The Person types a note in the side panel. Giving back by any route (Dock, side panel, shortcut, overview) sends it. The Agent receives it once, with its next result for that Space, including a result from `space_wait_for_control`. The server instructions tell the Agent what a Give-back note is.

## Acceptance

- One press of Give back still works with no note, and then results are unchanged.
- The note arrives once, in its own block, and not on the following call.
- A failed call does not lose the note.
- After a Hand-off ended by `space_resume`, the draft remains and nothing is sent.
- The page cannot read the draft or create a note (test with page key listeners and scripts).
- The note's text is not written to logs.
- The Technical specification covers the behaviour, limit and messages.
