# Point at elements in a note

Status: ready-for-agent
Blocked by: 01

## What

While the Person holds control, a button in the side panel starts pointing: the next click on the page picks an element and adds it to the draft. The pointer reaches the Agent as a ref and a description.

## Acceptance

- The picking click does not activate the page (no navigation, submit or focus change).
- Escape, or pressing the button again, cancels picking. Control changes cancel it too.
- The ref works with `browser_click` while the element is still there.
- When it is gone, the description still names kind, label and page address.
- No field value appears in the description, password fields included.
- Elements in frames are picked wherever a Snapshot can reach them; elsewhere the panel says it cannot.
- Up to 5 pointers, each removable from the draft.
