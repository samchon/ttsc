# Evidence campaign

A campaign has one engine build the same application with `@ttsc/evidence`, the Evidence arm, and without it, the Plain arm. One subject in one arm is a cell. [The README](../../../../benchmarks/evidence/README.md) documents the runner, commands, port blocks, checkpoints and retained record.

## Launch

1. Open the campaign issue and push an empty commit on the campaign branch.
2. Open a draft pull request recording the authorized matrix.
   - Record revisions, models, efforts, CLI versions and the archive digest.
3. Freeze every input of a cell.
4. Launch only authorized cells.

Use model `gpt-5.6-luna` and effort `high` unless the user names others. Never compare a cell run otherwise with the default cohort. Never run two commands on one run ID at once. Share one packed archive across parallel Evidence cells.

## Supervision

Every 30 seconds, check each cell's `events.jsonl` and `<stage>.log` growth, `state.json` and process liveness. Check its frozen configuration files under [integrity](integrity.md).

Only log growth proves work. A live process with no growth past the silence threshold is hung. Set that threshold above the longest silence of any finished objective, and record it.

After any restart, confirm every watcher is alive by seeing the dashboard advance. Take anything else to [recovery](recovery.md).

## Dashboard

The dashboard is the draft pull-request body. Every 5 minutes and after any state change, run `audit-suspensions`, then `dashboard`, and paste its output unchanged. Never write a value by hand; describe anomalies in prose outside it.

| Status                    | Action                                 |
| ------------------------- | -------------------------------------- |
| `ready`                   | Wait                                   |
| `running`                 | Watch                                  |
| `awaiting-review-verdict` | Resume under [Plain review](review.md) |
| `checkpointed`            | Derive a run; never resume             |
| `quality-failed`          | Resume                                 |
| `interrupted`             | Diagnose and resume                    |
| `completed`               | Close under [aggregate](aggregate.md)  |

Progress is the Git delta, not a completion percentage. Cost rounds to millions, so under half a million reads `0M`. Work time includes Review inspection and process time between objectives.
