# 03: CDP known-methods generator

**What to build:** The maintainer regenerates the CDP known-methods list with one command. The generator takes every command of every Chrome protocol revision from 125 to the pinned version, writes a sorted, deterministic list, and reports methods added and removed against the committed list. The pinned Chrome version is stored once and is the same one CI installs and the e2e defaults use.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "CDP known-methods generator").

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The pinned Chrome version is recorded in one place
- [ ] The generator writes the known-methods module as the union of all commands (`Domain.method`) from Chrome 125 to the pinned version, browser and JS protocols
- [ ] Output is sorted and deterministic: regenerating with no version change produces no diff
- [ ] The generator prints added and removed methods against the committed module
- [ ] Unit tests run the generator on small fixture protocol files with no network: union across versions, sorting, determinism, added/removed report
- [ ] The committed known-methods module is generated, not hand-edited
- [ ] Every pull request checks the committed module is well formed and sorted (offline)
- [ ] A nightly job regenerates the list and fails if the committed module is stale
