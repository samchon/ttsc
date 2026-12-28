# Running and checking

## Local runs

Run only `tsc --noEmit`, `go vet` and formatting locally, each for the affected packages. Leave builds, tests, benchmarks and measurements to CI unless the user explicitly orders one.

Run one check at a time per agent. Set `GOFLAGS=-p=2` for `go vet`. Start it only with 3 GB of memory free and while no other agent's `go` runs. End every process you started as soon as it has served.

Read the exit status of a finished check before you report it. A check covers a commit only if no uncommitted change affects its files. Report what stays unchecked.

## CI

Rely on CI only for the revision it ran, with every workflow job finished. Read the full logs, including those of passing jobs whose work changed.

`pnpm test` skips the TypeScript units when Go fails, so CI also runs `pnpm test:units`. Never meet the ten-minute job target by dropping cases or splitting jobs.

Record cases, behaviors and results in the pull request or commit message. Never put verification checklists or proof notes in code, tests or documentation. Claim preservation only for tested cases.
