# 13: Screenshots and preview capture

**What to build:** `browser_screenshot` with viewport, full-page, `target` clip, formats and quality, `path`/`overwrite`/`inline`, captures folder for large images, `includeOverlay` default off (hidden for one frame), CSS-pixel scaling unless `hiDpi` with `scale` in meta, pinch-zoom left as is, and settle before capture. Space preview capture path used later by the overview.

**Blocked by:** 02

**Status:** resolved

- [x] `screenshot-settle` and `preview-capture` e2e pass
- [x] Files are written owner-only
- [x] Image dimensions match CSS pixels unless `hiDpi`
