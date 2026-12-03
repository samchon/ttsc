# CI rehearsal and cutover

The `test` workflow runs the replacement while the `e2e` workflow preserves the ten legacy batches. The Windows job shares one host build between units and boundaries.

| Runtime cell | Node          | Installed compiler |
| ------------ | ------------- | ------------------ |
| Windows x64  | 24.x          | 7.0                |
| Linux arm64  | Package floor | 7.0                |
| macOS arm64  | Latest stable | 7.0                |
| Linux x64    | 24.x          | Pinned 7.1 nightly |

Go 7.0, Go 7.1, Linux race and TypeScript unit steps keep their own outcomes. `Require migrated unit outcomes` checks the IDs in `unit-transfers.json` against the two `go test -json` streams and the ordinary TypeScript runner's start and return events. A missing invocation, failed test, duplicate call or skip has no coverage. Download `unit-observations-*` to inspect the exact owner records.

Boundary case failures leave partial receipts and native traces. `verify boundary receipts` requires a completed receipt from all four cells, for the same checkout and attempt.

## Comparison

1. Collect matching first-attempt `build`, `e2e` and `test` runs per PR head.
2. Include at least five successful heads with equivalent runner and cache data.
3. Collect one additional successful cold dependency-cache pair.
4. Run the comparison and attach the report and excluded runs to the draft PR.

To run the cold pair, add the line `<!-- ttsc-cold-rehearsal -->` to the same-repository draft PR body before its next push. Both workflows bypass pnpm and Go dependency restores and use fresh directories. Remove the marker after both runs start so the next push uses normal caching. Common `build` and downstream workflows keep their normal caches.

Download each run's artifacts into the directory named by its run ID. Preserve the individual artifact directories so each cell profile stays next to its receipts.

```powershell
gh run download $testRunId --pattern 'boundary-observations-*-1' --dir (Join-Path $observationRoot $testRunId)
gh run download $e2eRunId --pattern 'e2e-observations-*-1' --dir (Join-Path $observationRoot $e2eRunId)
```

Pass the build, legacy and test run ID arrays in corresponding head order.

```powershell
& .github/workflows/scripts/compare-test-ci.ps1 `
  -BuildRun $buildRunIds -LegacyRun $e2eRunIds -TestRun $testRunIds `
  -ObservationRoot $observationRoot
```

First-party wall time starts at the first of the three workflow creations. The legacy projection combines `build`, the unit verdicts and `e2e`. Windows legacy unit time ends at the last shared unit or cache save step. The replacement runs under `build` and the whole `test` workflow, including the new receipt checks. Both projections include scheduling alongside both populations. Verify actual scheduling after cutover.

The report records cell setup, test and runner durations. Its whole-PR projections cover Actions workflows. Record external check timestamps from the PR separately. Keep cold times separate from normal medians. Include failed, cancelled, missing and retried samples in the publication.

The baseline Windows unit job spent 6 minutes 19 seconds compressing a cache before another job won reservation for the same key. Read both cache-save steps before attributing elapsed time to test work. Record contention caused by running both workflows in the pair's notes.

The report checks the packed SDK's compiler version and compares the selected 7.1 leaf's version and gitHead with the legacy nightly. It checks the observed second Go SDK for the Windows and 7.1 delegation lanes. Review the ranked batch and fallback case durations separately because fallback time is inside the batch. The process summary counts one observed start per invocation and lists incomplete writers. Its command names describe trace observations. Attribute native phases using domain ownership counters and report unobserved work as unknown.

## Removal and backout

- Verify all assertion owners and permitted skips against the migration inventory.
- Prove that cache, watch and installed-target regressions fail the candidate.
- Require five matched successful normal pairs and one separate cold pair.
- Require at least a 50% reduction in median first-party PR elapsed time.
- Recheck master rulesets and branch protection for `e2e` check contexts.
- Remove the old workflow and its owned callers, setup and unused fixtures.
- Remove the cold marker evaluation after the rehearsal.
- Preserve the `experimental/nestia` E2E command and typia compatibility.
- Record the removal commit and verify an ordinary PR run after cutover.

If the ordinary PR loses a required verdict, revert the removal commit and run the restored matrix. Record the exact failing case and its owner before retrying cutover.
