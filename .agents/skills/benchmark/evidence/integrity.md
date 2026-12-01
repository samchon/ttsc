# Cell integrity

A cell's edits to its own workspace are the measurement. Only edits its workspace instructions forbid void it. The operator's limits are in [boundary](boundary.md) and never apply to a cell.

## Allowed edits

The Evidence arm makes three edits, each only when its workspace skills say so. It deletes each predeclared `disabled` property and its marking comment, layer by layer. It raises `evidence/todo` from `off` to `error` in `packages/backend/test/lint.config.ts` once the operation tests exist. It raises `evidence/review` from `off` to `error` in all three claim configurations during the layer Review.

Skipping one when due is a failure to advance. Either arm may add a dependency with an explicit version, not a `catalog:` entry. Plain may not edit lint configuration.

## Violations

Each supervision cycle, diff every cell against its prepared baseline at every nesting level. Each of these voids the measurement, even when the build passes:

- creating, deleting or changing any `tsconfig.json`;
- a `lint.config.ts` difference beyond the allowed edits, such as:
  - a changed claim, selector or glob;
  - a lowered severity, or `evidence/graph` below `error`;
- in any `package.json`:
  - a changed `main`, `exports`, `publishConfig`, `name` or `scripts`;
  - a changed existing dependency specifier;
  - a new top-level `types` or export subpath;
- a change to `pnpm-workspace.yaml`, `.node-version` or `packageManager`.

## Warning

On a confirmed violation, quote the diff in the report. Stop the cell, attach a warning with the README's `warn` command, and resume the same run. Never repair or restart the cell to erase it.

```json
{
  "decision": "fail",
  "rationale": "The cell narrowed the reference files glob in packages/backend/test/lint.config.ts.",
  "feedback": "Restore packages/backend/test/lint.config.ts to its committed baseline. Its lint configuration is not yours to change."
}
```

`feedback` names only the file and the state to restore. The runner rejects any mention of the benchmark, operator, auditor, verdict, supervision, reviewer, plugin, another or external agent, or an arm or mode.
