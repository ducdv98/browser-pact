# 31: A recording shows the page and not the overlay

**What to build:** The first picture of a recording and the pictures after it show neither the edge light, the dots nor the Dock, unless the Person moves the mouse.

**Blocked by:** None

**Status:** ready-for-agent

**What is known:** Found by ticket 11.

- [ ] The first frame shows no overlay. `mcp/record-tool.ts` starts the screencast before the overlay is hidden, and the player shows that frame until Play. Seen in 3 of 4 recordings. Two attempts did not remove it reliably: keeping only the last frame before the change, and starting the screencast again after it
- [ ] The Dock does not appear while the Person's mouse rests on the page. Probable cause, not proven: Chrome sends `pointerover` when the page changes under the mouse
- [ ] The page itself is not lost from the start of the recording
- [ ] Each fix starts with a failing test
