# 39: The tests pass on hosted Linux desktops

**What to build:** Every e2e file passes the first time on hosted Linux: headless, Xvfb, openbox and GNOME Wayland. Each cause is found and fixed in the product, or in the test when the test is wrong.

**Blocked by:** None

**Status:** ready-for-agent

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [ ] `claude-session` on x64 headless hung until the job's 20 minutes were over. Whatever hangs, the file ends by itself in a time limit
- [ ] `take-over`, "a tool that a closed tab or Stop ends says once how much input went out": `INPUT_INTERRUPTED` instead of `STOPPED` (openbox and Xvfb, twice)
- [ ] `take-over`, "an action that Stop or a closed tab ends after a press says how much input went out": `true !== false` at line 374 (Xvfb, twice)
- [ ] `person-focus` on Wayland, twice: three tests, the Person's window does not get the focus back. It passed 16 local Wayland runs of ticket 33
- [ ] `screenshot-settle` on Wayland, twice: "The page never changed in time; last: 425 ms"
- [ ] `files` on openbox, twice: a page got no files of an ordinary folder that was dropped
- [ ] `site` on openbox and Xvfb, twice: "The controls should fade and show the Dock in the video"
- [ ] `human-input-race` on Wayland, twice: "The Dock should have moved during the action"
- [ ] `record-first-frame` on Wayland, passed on retry: the Dock should have stayed hidden
- [ ] A product defect has a test that fails without its fix; no test is skipped or loosened
- [ ] The files above pass five times in a row on their hosted platform
