# Recovery

Diagnose before acting, and preserve every run. Derive a run from the `backend-start` checkpoint only for an instruction defect after it. Restart only when recovery is impossible. [The README](../../../../benchmarks/evidence/README.md) gives the resume and derive commands.

| Observed | Action |
| --- | --- |
| A frozen file was edited | Confirm under [edits](edits.md), warn, resume |
| Stopped, died, or failed to launch or resume | Diagnose; resume the run |
| Live process, log silent past threshold | Stop it, free its ports, resume |
| No objective left | Nothing; never restart a finished cell |
| `inspection/` holds only a prompt and schema | Nothing; it is running |
| Status `blocked` | Resume; it is a measured outcome |
| Ports held without a runner of their own | Free the ports, resume |
| `awaiting-review-verdict` | Resume under [Plain review](review.md) |
| Repository defect | Fix it where [edits](edits.md#your-edits) allows |
| Anything else | Note it in the pull request; change nothing |

Find the failing instruction, process result and session in `state.json`, `events.jsonl` and the stage logs. Trust log growth over `state.json`, which is only the runner's last write.

- Copy `state.json` aside before resuming; a resume overwrites it.
- Read the launcher's output after resuming; it reports a refused launch.
- Resume with the cell's own model and effort.
- If a resume fails, diagnose it and recover from the last checkpoint.
- Never edit a checkpoint or its source run.
- Report a derived run's inherited and new measurements together.

To cancel, stop the watchers, then every benchmark and native process, and confirm none remains. Keep every run directory, and report each cell as incomplete.
