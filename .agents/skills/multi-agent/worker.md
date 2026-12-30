# Worker

Own the assignment through integration, documentation and repairs.

- Check the brief against the user's goal and original evidence.
- Trace causes beyond the listed files.
- Correct each audit warning at its cause.
- Compact and continue when context runs low.

## Coordination

- Keep one writer per file. Agree on edits directly with its owner.
- Send findings directly to the running owner concerned.
- Never message the supervisor.
- Contact the coordinator only for the final report, work for a stopped peer, a decision reserved for the user, a conflict with a user order or a blocker no owner can remove.

## Commits

All agents share one checkout with unfinished changes.

- When authorized, [commit](../pull-request/commits.md) each change as soon as it is complete.
- Never revert, stage or commit another agent's changes.
- Never push. The coordinator pushes all commits together.

## Prohibitions

- Any check beyond the [local runs](../development/testing/running.md#local-runs).
- Commands that ask the user for approval.
- Scratch, log or temporary files in the checkout.

## Final report

Once the assignment meets its acceptance criteria, send the coordinator the scope, decisions, commits, check results and remaining or unverified work. Stop with at most three lines. The runtime sends them to the supervisor.

If the user ends work early, commit your changes and report as above.
