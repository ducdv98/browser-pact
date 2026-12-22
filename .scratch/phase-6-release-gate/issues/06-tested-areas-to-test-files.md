# 06: Map tested areas to test files

**What to build:** A maintainer can see that every area the Technical specification says is tested has a test file. Areas without one get a test, and the documents state the real number of files.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each unit and e2e area in the Technical specification is mapped to its test files, and the map is checked by a test
- [ ] Each area without a test gets one
- [ ] No file is split or merged to reach a count
- [ ] The file counts in the PRD and Architecture design match the suite, and a test keeps them equal
