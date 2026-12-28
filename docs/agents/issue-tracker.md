# Issue tracker: Local Markdown

Specs and tickets for this repo live as markdown files under `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
- Category is optional: when an issue has one (`bug` or `enhancement`), it's a `Category:` line beside `Status:`
- Comments and conversation history append to the bottom of the file under a `## Comments` heading
- A finished ticket's `Status:` line reads `done`. It replaces the triage state: `done` is outside the triage roles, and triage leaves done issues alone
- Older tickets read `resolved`, sometimes with a note after it. Treat `resolved` as `done` and leave those files as they are

## Version control

**`.scratch/` tracked in git: yes.** _(Set to `no` if `.scratch/` is listed in `.gitignore`; specs and tickets then stay on this machine only.)_

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "mark the ticket done"

Set the ticket file's `Status:` line to `done`. If `.scratch/` is tracked in git, commit that change.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.
