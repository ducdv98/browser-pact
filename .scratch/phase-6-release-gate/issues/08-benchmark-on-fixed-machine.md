# 08: Benchmark on the fixed CI machine

**What to build:** The benchmark runs by manual dispatch on the hosted `ubuntu-24.04` x86_64 runner, headless with the pinned Chrome, and fails when a measure is more than 20% slower than its target.

**Blocked by:** 07 (Quiz site and scripted benchmark)

**Status:** ready-for-agent

- [x] One table holds the targets; a range counts as its upper bound, and the overhead limit is 0.6 ms (`scripts/g6-checks.ts`; `tests/unit/check-g6.test.ts` compares it with the Technical specification)
- [x] A measure at its limit passes and one just over it fails; being faster is never a failure (`tests/unit/check-g6.test.ts`)
- [x] `check:g6` refuses benchmark evidence from any other machine type (`tests/unit/check-g6.test.ts`)
- [ ] Three runs are made; if their medians differ by more than 10%, the owner chooses another fixed machine
- [ ] Each missed target is fixed, or has its own ticket that blocks ticket 18
- [ ] No target is changed to fit a result

**Note:** The targets have never been measured on this machine. Expect some to miss.

## What is left

The dispatch and the comparison are built and tested, but nothing has run on the hosted machine yet. The three open boxes need hosted runs, after tickets 24 and 25 are merged:

1. Make the three runs and compare them, with the commands below.
2. Give each missed target a fix or a ticket that blocks ticket 18. Tickets 24 and 25 cover the misses that ticket 07 saw on another machine.
3. Confirm that no target was changed to fit the results.

## Use

A dispatch of the CI workflow with `run=benchmark` runs only the typecheck and the benchmark. The branch must be pushed, and must not move between the runs. `gh workflow run` prints nothing useful to a script, so the runs are found by their commit.

```sh
BRANCH=phase-6-ci-fixes
COMMIT=$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)
for n in 1 2 3; do gh workflow run ci.yml --ref "$BRANCH" -f run=benchmark; done
sleep 30

OUT=$(mktemp -d)
IDS=$(gh run list --workflow ci.yml --commit "$COMMIT" --event workflow_dispatch --json databaseId,displayTitle \
  --jq '[.[] | select(.displayTitle == "Scripted benchmark")][:3][].databaseId')
echo "$IDS"    # three ids; if not, wait and list again
for id in $IDS; do
  gh run watch "$id" --interval 30 > /dev/null
  gh run download "$id" --name benchmark-evidence-1 --dir "$OUT/$id"
done
npm run benchmark:compare -- "$OUT"/*
```

A run with a missed target is red and still has its evidence. A run without evidence did not finish the benchmark: its `e2e-benchmark-1-logs-1` artifact may hold the logs. Start a new run instead of re-running it.

`benchmark:compare` exits 0 when every measure is steady, 1 when one is not, and 2 when the files cannot be compared. It also prints the targets that each run missed; that does not change its exit status.

## Decisions for the owner to review

- **The benchmark is a choice of the CI workflow, not a workflow of its own.** GitHub starts `workflow_dispatch` only for a workflow file on the default branch, and a run uses the file of the ref it is started on ("Each workflow run will use the version of the workflow that is present in the associated commit SHA or Git ref of the event", GitHub's page "Triggering a workflow"). `ci.yml` is on `main`, so its branch version, with the new input, can be started before a merge. GitHub does not say in words that inputs are checked against the same version; if it refused the input, no run would start. Alternative: a new workflow file after the merge to `main`. Undo: remove the `run` input and what reads it in `ci.yml`.
- **It is one more entry of the e2e matrix, not a job of its own.** It shares the Chrome and package steps, and an ordinary CI run gets no skipped job, which `check:g6` would count as a failure. Undo: the `BENCHMARK` branch of the planning step.
- **A benchmark run does not count as CI.** It is named "Scripted benchmark", and `check:g6` passes over runs with that name and refuses one named with `--run`. Runs share no concurrency group, so they cannot cancel each other.
- **"Differ by more than 10%" is judged for each measure:** the largest of the three medians less the smallest, divided by the smallest. Exactly 10% is steady. One unsteady measure makes the machine unsteady. Alternatives: the distance from the middle median, which is milder, or the task time alone. Undo: `compareRuns()` in `bench/compare-runs.ts`.
- **Proposed: the last started of the three runs is the gate evidence**, so that nobody picks the best one. Its file is committed as `evidence/benchmark-scripted.json`. Later code changes make it stale, so ticket 19 needs a run on the final commit.
