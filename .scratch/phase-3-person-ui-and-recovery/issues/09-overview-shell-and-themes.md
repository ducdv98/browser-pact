# 09: Overview shell, card mapping and themes

**What to build:** The Overview page lists one card per Space in stable oldest-first order from a pure state-to-card mapping (state label, last line, primary action per the table), with host-and-path addresses, in-place live previews every 2.5 s, responsive columns, filters All, Needs you and Paused with counts, header status (Broker, browser, update), an empty state with example prompts, and light and dark themes that follow the system live. Shows a reconnecting state across service worker restarts.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Card mapping unit covers every state row
- [ ] Previews update in place without rebuilding cards
- [ ] Addresses never show query or fragment
- [ ] Filters and counts correct, including failed under Needs you
- [ ] Themes follow the system and switch live
- [ ] `overview-theme` passes
