# Aggregate

`benchmarks/evidence/aggregate` is what a campaign publishes. Run `audit-suspensions`, then `report`, and commit what it wrote, never charts. Derive each published figure a second way, such as stage sums against the cell total, and publish neither if they disagree.

## Coverage

Only Plain is measured, over the thirteen reference edges from requirement anchors to tests, properties and journeys. The Evidence arm satisfies them by construction.

Review each finished workspace read-only and count each edge's eligible and reached population. Then run `pnpm --filter @ttsc/benchmark-evidence coverage <measurement.json>`. Report its assumptions: branch weighting and independence of serial hops.

## Closing

A cell is complete when:

- `state.json` is `completed`;
- every instruction has a terminal checkpoint;
- the last process exited zero or by a runner-owned shutdown.

Review each finished workspace read-only against `docs/analysis/**` as the specification; requirements are never defects.

Report each run's identity, status, tokens, cost, times, exit and unknowns. Never reconstruct an unretained number, and never delete a run directory.

Commit the regenerated aggregate, run an [overall self-review](../../review/SKILL.md#overall-self-review), and merge once the cohort is closed and checks are green.
