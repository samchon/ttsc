# CI rehearsal and cutover

The `test` workflow runs the replacement while the `e2e` workflow preserves the ten legacy batches. The Windows job shares one host build between units and boundaries.

| Runtime cell | Node          | Installed compiler |
| ------------ | ------------- | ------------------ |
| Windows x64  | 24.x          | 7.0                |
| Linux arm64  | Package floor | 7.0                |
| macOS arm64  | Latest stable | 7.0                |
| Linux x64    | 24.x          | Pinned 7.1 nightly |

Go 7.0, Go 7.1, Linux race and TypeScript unit steps keep their own outcomes. `Require migrated unit outcomes` checks the IDs in `unit-transfers.json` against the two `go test -json` streams and the ordinary TypeScript runner's start and return events. A missing invocation, failed test, duplicate call or skip has no coverage. `test_unit_transfer_ledger_lists_every_named_unit_owner` fails when a migration record names a Go test or unit file that the ledger omits, so every named owner is under this gate. Download `unit-observations-*` to inspect the exact owner records.

Each selected TypeScript module must export a callable named after its file. A malformed module fails its run independently of healthy neighbors. Transfer receipts require start followed by success. TypeScript pairs must agree on writer and invocation identity and advance the writer sequence.

The TypeScript unit step has a 30-minute timeout. Following steps verify and upload the unit observations after a step failure, so a stalled unit leaves its last import or invocation in the partial trace. macOS job `144880284375` stopped emitting console results during `test:units`; the console alone does not identify the unfinished operation.

Run `47325771645` completed all candidate jobs. The macOS TypeScript unit step took 424 seconds. Linux x64 passed the installed 7.1 Graph case. This run predates the three added unit receipt requirements.

Boundary case failures leave partial receipts and native traces. `verify boundary receipts` checks every cell against the IDs and skip reasons in `ci-coverage.json`. Each cell must report the same checkout and attempt as the gate. Review ledger changes alongside the assertion transfers they certify. `test_boundary_coverage_ledger_lists_every_named_boundary_id` fails when a migration record cites a boundary ID that no cell plans, so a callback cannot leave together with its ID while a record still names it.

## Retained legacy owners

The domain records keep some legacy registrations as the only executed owner of a distinction. [`retainedLegacyBoundaries`](../src/boundaries/retainedLegacyBoundaries.ts) runs each of them under its legacy ID, after the other boundaries of its cell. The records' "retain", "keep" and "remains in rehearsal" rows refer to these receipts.

| Cell | Retained entries |
| --- | --- |
| Windows x64 | The cross-volume typed native config callback, skipped without a second writable volume |
| Linux arm64 | The `runtime`, `metro` and `graph` batches |
| macOS arm64 | The `vite`, `esbuild` and `webpack` batches |
| Linux x64 (7.1) | The `bun` batch and the 170 fallback callbacks without another owner |

Each batch keeps its legacy shared workspace. The fallback callbacks run under the private temporary parent the legacy scenarios batch used. The placement follows the legacy cell durations: the Windows job also runs every unit, so the 7.1 cell takes the fallback callbacks and the toolchains they need.

Each retained entry runs on one cell, where the legacy matrix ran it on all four. The legacy Linux x64 job also switched the whole workspace to the 7.1 nightly; the candidate 7.1 cell keeps the workspace on 7.0 and installs 7.1 through the packed SDK. After cutover, a retained entry's branches for the other platforms, and its runs against the 7.1 workspace, have no executed owner. The exception is `test_bun_content_mapper_permissions_and_dependencies`: TypeScript 7.0 has no content mappers, so it runs last on its cell, after the shared workspace reopens on the pinned nightly. On 2026-12-06 the repository owner accepted this loss instead of a four-cell retained matrix.

The 55 other fallback callbacks run under boundary owners. 26 keep their legacy IDs, and 29 run inside the compiler, watch, unplugin, native, runtime and utility boundaries that call them. The Evidence and LSP batches run through `evidence.backend` and `compiler.lsp.contributors`. `legacy-unregistered.txt` lists the case modules that no legacy entry ran at baseline. Those modules and the helpers only they import carry no executed assertion.

## Comparison

1. Collect matching first-attempt `build`, `e2e` and `test` runs per PR head.
2. Include at least five successful heads with the final coverage and equivalent runner and cache data.
3. Collect one additional successful cold dependency-cache pair.
4. Run the comparison and attach the report and excluded runs to the draft PR.

To run the cold pair, add the line `<!-- ttsc-cold-rehearsal -->` to the same-repository draft PR body before its next push. Both workflows bypass pnpm and Go dependency restores and use fresh directories. Remove the marker after both runs start so the next push uses normal caching. Common `build` and downstream workflows keep their normal caches.

Download each run's artifacts into the directory named by its run ID. Preserve the individual artifact directories so each cell profile stays next to its receipts.

```powershell
gh run download $testRunId --pattern 'boundary-observations-*-1' --dir (Join-Path $observationRoot $testRunId)
gh run download $testRunId --pattern 'unit-observations-*-1' --dir (Join-Path $observationRoot $testRunId)
gh run download $e2eRunId --pattern 'e2e-observations-*-1' --dir (Join-Path $observationRoot $e2eRunId)
```

Pass the build, legacy and test run ID arrays in corresponding head order.

```powershell
& .github/workflows/scripts/compare-test-ci.ps1 `
  -BuildRun $buildRunIds -LegacyRun $e2eRunIds -TestRun $testRunIds `
  -ObservationRoot $observationRoot
```

First-party wall time starts at the first of the three workflow creations. The legacy projection combines `build`, the unit verdicts and `e2e`. Windows legacy unit time ends at the last shared unit or cache save step. The replacement runs under `build` and the whole `test` workflow, including the new receipt checks. Both projections include scheduling alongside both populations. Verify actual scheduling after cutover.

The report records cell setup, test and runner durations. The whole-PR summary reports the median and range among normal pairs with complete Actions projections. Record external check timestamps from the PR separately. Keep cold times separate from normal medians. Publish failed, cancelled, missing and retried samples with their run IDs and recorded statuses.

The baseline Windows unit job spent 6 minutes 19 seconds compressing a Go cache before another job won the reservation. Unit jobs now publish the first-party Windows x64, Darwin arm64 and Linux x64 caches. The Linux arm64 boundary publishes its cache. Legacy E2E jobs only restore. The first-party keys can fall back to the shared build snapshots. Use the reported Go cache-save durations to attribute setup time. Record any remaining cache contention with each pair.

The report checks the packed SDK's compiler version and compares the selected 7.1 leaf's version and gitHead with the legacy nightly. It checks the second Go SDK for the Windows and 7.1 delegation lanes. It requires the recorded IDs for every legacy batch and fallback callback. Review batch and nested fallback durations separately. The process summary reads nested traces, counts one observed start per writer and invocation, and lists incomplete writers. Attribute native phases using domain ownership counters and report unobserved work as unknown.

Each timing pair also requires successful unit reports for all three unit hosts. Their checkout, Actions run and attempt must match the boundary receipts. The reports must cite the current unit ledger's digest.

Use the Windows durations from baseline run `47176785190` to rank migration work. Exclude that run from the paired comparison because it lacks fallback receipts.

The four legacy artifacts from run `47197195260` pass the comparison's input reader. Each carries ten batch outcomes and 225 fallback receipts with the planned skips. The same head's build and candidate failed, so the report excludes it from timing.

Run `47285259147` recorded ten batch outcomes and 225 fallback receipts on every cell. It exposed a missing legacy disposition for the high-descriptor test. The ledger's `legacy.skips` now requires the non-Darwin skip and permits the Darwin skip only through the existing kernel-cap observation. Only the comparison's legacy reader applies these per-cell skip rules; the legacy workflow itself does not, so a legacy run counts as evidence only after that reader accepts it. Linux-only watcher callbacks and the Windows cross-volume callback now emit their platform skips. Case-sensitivity setup and unavailable Node loader observation also report their existing capability limits. Earlier receipts that reported an unsupported host as a return fail the updated ledger.

The successful runs `47325771604`, `47325771657` and `47325771645` share one head. The comparison excludes them because the Windows legacy runner used image version `20261129.326.1` and the candidate used `20261123.321.1`.

## Regression controls

The following Windows controls ran against `e446b2be0`. Each unmodified owner passed. The changes were confined to a Go build overlay or a Node module load in a local test process.

| Control | Isolated change | Observed failure |
| --- | --- | --- |
| `test_runtime_executable_identity_preserves_cross_command_authority` | Read the executable on a matching digest-cache hit. | The returned hash came from the file instead of the recorded digest. |
| `TestCheckServeUpdatesEachChangedSourceOnce` | Reject resolved changed inputs and reload the resident Program. | Diagnostics still cleared. Telemetry showed two Program loads and zero updates. |
| `packaging.compiler-outputs` | Resolve the compiler from the installed SDK root for every project. | The nightly leaf selected the root's TypeScript 7.0.2 manifest instead of its 7.1 alias. |

The staged Evidence unit rejected a local Go overlay that allowed a host to cite zero units. The migration gate rejected a copied Windows trace with the Graph decoder return event omitted and passed after the event was restored.

Two local runner controls exposed existing false verdicts. A selected empty or noncallable module produced no registration error, and the misnamed module ran its unrelated callback. The transfer gate accepted reversed Go and TypeScript event sequences while still rejecting a detached result.

## Removal and backout

- Verify all assertion owners and permitted skips against the migration inventory.
- Give each portable assertion an executed unit owner in its package's runner.
- Require operation counts and failure/recovery controls for the cache, format, compiler and watch contracts where identical output can hide repeated work.
- Prove that cache, watch and installed-target regressions fail the candidate.
- Require five matched successful normal pairs and one separate cold pair.
- Require at least a 50% reduction in median first-party PR elapsed time.
- Recheck master rulesets and branch protection for `e2e` check contexts.
- Remove the old workflow and its owned callers, setup and unused fixtures.
- Remove the cold marker evaluation after the rehearsal.
- Preserve the `experimental/nestia` E2E command and typia compatibility.
- Record the removal commit and verify an ordinary PR run after cutover.

If the ordinary PR loses a required verdict, revert the removal commit and run the restored matrix. Record the exact failing case and its owner before retrying cutover.
