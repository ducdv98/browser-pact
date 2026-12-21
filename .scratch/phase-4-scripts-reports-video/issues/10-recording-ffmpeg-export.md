# 10: MP4 and GIF export

**What to build:** `export` mp4 and gif render the same player in a headless Chrome with a temporary profile and pipe frames to ffmpeg. Without ffmpeg on the path the call returns `FFMPEG_MISSING` and never installs anything.

**Blocked by:** 09

**Status:** resolved

- [ ] MP4 and GIF export produce playable files where ffmpeg exists
- [ ] `FFMPEG_MISSING` returned when absent (unit test with a fake binary)
- [ ] E2E for real ffmpeg is skipped with a reason where ffmpeg is missing
