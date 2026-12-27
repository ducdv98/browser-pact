# 14: Panel recording controls

**What to build:** While recording, the Controls tab shows elapsed time and Stop recording. Pressing it sends the `panel` event `stop-recording` so the Agent's server stops the recording and exports `recording.html`.

**Blocked by:** 11, 08

**Status:** resolved

- [x] Elapsed time shown only while recording
- [x] Stop recording ends the recording and writes `recording.html`
- [x] Only trusted clicks trigger it
