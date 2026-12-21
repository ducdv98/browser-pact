# 09: HTML player and export

**What to build:** `export` html (default) writes `recording.html`: steps beside the video, scrubber with step marks, speeds, skip-idle with `skipIdle` and `maxIdleMs`, WebM save, captions from a same-tab report, drawn cursor and click rings for `live: false`, frames up to 60 MB embedded and a frames folder beside it above that.

**Blocked by:** 08, 06

**Status:** resolved

- [ ] Exported player plays the recording with captions and step marks
- [ ] `live: false` export draws cursor and rings
- [ ] Large recording uses the frames folder
- [ ] Player opens without any tool or server
