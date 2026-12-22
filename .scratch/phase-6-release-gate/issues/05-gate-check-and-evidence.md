# 05: `check:g6` and the evidence format

**What to build:** A maintainer runs one command and sees every item of the PRD acceptance checklist as pass, fail, missing or stale for the current commit, each with a pointer to its evidence. Items proven by CI are read from the hosted run; the others come from evidence files.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `check:g6` lists every acceptance item and exits with an error unless all pass
- [ ] Evidence is one small JSON format: item, verdict, commit, date, platform, browser version, measurements and source
- [ ] Missing, failing and malformed evidence fails its item; an unreadable CI result counts as missing
- [ ] Evidence from another commit is stale if shipped or test code changed since; changes to evidence, documents or the site alone do not make it stale
- [ ] Evidence with user names, home paths, tokens or page data is refused
- [ ] The verdicts come from a pure function, unit-tested with fixture evidence for each case in the spec
- [ ] The input-isolation counts appear in the output
