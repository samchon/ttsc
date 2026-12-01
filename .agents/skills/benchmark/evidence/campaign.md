# Evidence campaign

A campaign has one engine build the same application with `@ttsc/evidence`, the Evidence arm, and without it, the Plain arm. One subject in one arm is a cell. [The README](../../../../benchmarks/evidence/README.md) documents the runner and its commands.

## Launch

1. Open the campaign issue and push an empty commit on the campaign branch.
2. Open a draft pull request recording the authorized matrix.
   - Record revisions, models, efforts, CLI versions and the archive digest.
3. Freeze every input of each authorized cell, then launch it.

Use model `gpt-5.6-luna` and effort `high` unless the user names others, and never compare such a cell with the default cohort. Never run two commands on one run ID at once. Share one packed archive across parallel Evidence cells.

## Supervision

Every 30 seconds, check each cell's log growth, `state.json`, process liveness and frozen files under [edits](edits.md). Only log growth proves work. A live process silent past the threshold is hung; set the threshold above the longest silence of any finished objective, and record it.

After a restart, confirm every watcher is alive by seeing the dashboard advance. Take anything else to [recovery](recovery.md).

## Dashboard

The dashboard is the draft pull-request body. Every 5 minutes and after each state change, run `audit-suspensions`, then `dashboard`, and paste its output unchanged. Describe anomalies in prose outside it.

| Status                    | Action                                 |
| ------------------------- | -------------------------------------- |
| `ready`                   | Wait                                   |
| `running`                 | Watch                                  |
| `awaiting-review-verdict` | Resume under [Plain review](review.md) |
| `checkpointed`            | Derive a run; never resume             |
| `quality-failed`          | Resume                                 |
| `interrupted`             | Diagnose and resume                    |
| `completed`               | Close under [aggregate](aggregate.md)  |
