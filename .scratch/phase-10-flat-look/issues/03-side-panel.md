# Side panel: flat look

Status: ready-for-agent
Blocked by: 01 (colour table in the Technical specification)

## What

Restyle `extension/src/panel/panel.css`: a header on `rail`, the four views as underlined tabs, views without boxed glass, network requests and console entries as rows separated by hairlines with the selected request marked in `accent`, request detail on `inset`. Monospace for addresses and request data.

## Acceptance

- Controls, Repro, Network and Console looked at with content, empty, and with long text, at the narrowest panel width.
- A paused Space still has one main action, Resume.
- Errors and warnings are told by a word as well as a colour.
- The Give-back note, element pointers and recording controls work as before.
- The same in Firefox's sidebar, which uses the same files.
