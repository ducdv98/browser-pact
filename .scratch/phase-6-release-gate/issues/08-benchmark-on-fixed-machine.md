# 08: Benchmark on the fixed CI machine

**What to build:** The benchmark runs by manual dispatch on the hosted `ubuntu-24.04` x86_64 runner, headless with the pinned Chrome, and fails when a measure is more than 20% slower than its target.

**Blocked by:** 07 (Quiz site and scripted benchmark)

**Status:** ready-for-agent

- [ ] One table holds the targets; a range counts as its upper bound, and the overhead limit is 0.6 ms
- [ ] A measure at its limit passes and one just over it fails; being faster is never a failure
- [ ] `check:g6` refuses benchmark evidence from any other machine type
- [ ] Three runs are made; if their medians differ by more than 10%, the owner chooses another fixed machine
- [ ] Each missed target is fixed, or has its own ticket that blocks ticket 18
- [ ] No target is changed to fit a result

**Note:** The targets have never been measured on this machine. Expect some to miss.
