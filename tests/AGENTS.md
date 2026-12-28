# Tests

`tests/` holds one test program per package, named `test-<package>`, and the shared `utils`. A program runs every `test_*.ts` file under its `src/features/`. `test-e2e` holds the E2E tests. Go unit tests live beside their packages. How a case is written and run belongs to [testing](../.agents/skills/development/testing/SKILL.md).

## Cases

Export `test_<name>` from `src/features/**/test_<name>.ts`. An E2E case keeps its scenarios in `<package>/scenes/case_*.ts` and its inputs in `fixtures/<package>/`. Register it as a boundary in `runCandidateBoundaries` and plan its ID per cell in `migration/ci-coverage.json`. Give a long case that needs no installed SDK `"lane": "companion"`, which a cell runs in a second process.

Reuse `utils` and the program's own `internal/`, never another program's.

## Runs

`--include` and `--exclude` select files whose names contain any listed term:

```powershell
pnpm --filter @ttsc/test-unplugin start --include=x,y
```

`pnpm test:units` runs the unit programs together. Every unit run executes its files in up to four worker processes, one file at a time per worker. A worker serves one program and keeps its loaded modules between files, while its temporary folder is its own. So a case must not depend on another case's order, state or fixed paths and ports.

A case returns `false`, and a Go test calls `t.Skip`, only on the platforms that `utils/src/internal/unitPopulation.ts` lists for it; any other skip fails the run.

The unit runner fails a case that starts any process, and names the command. There is no exception; the Windows query for a directory's case policy is answered in process. It also fails a case that connects or sends to another machine, looks up a name, or writes into the checkout or the user's home outside its temporary folder, also through a link. A case that counts calls with the profiler runs in `runCoverageCase`, because V8 counts per thread and the unit coverage needs the worker's own counts. No case may replace a timer, `Atomics.wait`, `AbortSignal.timeout`, `Date.now`, `process.arch`, `process.execPath`, `process.platform` or the `write` of a standard stream. A listener's deed counts for the case that added it, not for the one that emits.

No timer of more than one millisecond ends by itself in a TypeScript unit case, whether the case or the product started it. A deadline that only ends a hung case therefore needs no attention. A case that tests a period ends it with `expireTimer` from `utils/src/internal/`, and one that tests what a long rest leaves alone ends every timer with `expireAllTimers`. A case that needs the clock to pass the stamp of a file calls `passClock`. `config/test-units.mjs` refuses any other loop that asks the clock.

`config/test-go.mjs` refuses the same deeds in a Go unit test and names the test: a program, another machine, a write outside its temporary folder and a wait of more than one millisecond. A call through `golang.org/x/sys` is no exception. Let a hung test reach the limit of `go test`, and run a test of a period in a `synctest` bubble.

No Go test may change a package variable that a product file declares, nor what the variable leads to. Give the code under test a value of its own instead. `config/go-unit-guard/check` finds such a change by its types. It also refuses every function of the system that the guard does not know, and says where to name a new one.

Run `pnpm build` before an E2E run. An E2E run selects one compatibility cell:

```powershell
pnpm --filter @ttsc/test-e2e start --boundary-cell=win32-x64
```
