# Edits

## Cell edits

A cell's edits to its workspace are the measurement. Only edits its workspace instructions forbid void it.

The Evidence arm makes three edits when its workspace skills say so. It deletes each predeclared `disabled` property and its marking comment, layer by layer. It raises `evidence/todo` from `off` to `error` in `packages/backend/test/lint.config.ts` once the operation tests exist. It raises `evidence/review` from `off` to `error` in all three claim configurations during the layer Review. Skipping one when due is a failure to advance.

Either arm may add a dependency with an explicit version, not a `catalog:` entry. Plain may not edit lint configuration.

Each supervision cycle, diff every cell against its prepared baseline at every depth. These void the measurement even when the build passes:

- creating, deleting or changing a `tsconfig.json`;
- a `lint.config.ts` change beyond the allowed edits;
- in a `package.json`:
  - a changed `main`, `exports`, `publishConfig`, `name` or `scripts`;
  - a changed existing dependency specifier;
  - a new top-level `types` or export subpath;
- a change to `pnpm-workspace.yaml`, `.node-version` or `packageManager`.

On a confirmed violation, quote the diff in the report. Stop the cell, attach a warning with the README's `warn` command, and resume the same run. The warning's `feedback` names only the file and the state to restore. Never repair or restart the cell to erase a violation.

## Your edits

Never change:

- in `benchmarks/evidence/template/**`:
  - a `tsconfig.json` or `lint.config.ts`;
  - a `package.json`'s `main`, `exports`, `publishConfig`, `types` or subpaths;
- `benchmarks/evidence/requirements/**`;
- a measured workspace;
- a cell's reasoning, by prompting, advice, weakened gates or subject answers;
- what Plain sees, by showing it Evidence material.

Report a frozen file that must change, with its line, and wait for an instruction naming it.

Fix `benchmarks/evidence/src/**` at any time, and commit it before a resume; a resume needs a clean descendant of the cell's `benchmarkRevision`. Fix `benchmarks/evidence/instructions/**` only while no live cell will reach the change. Fix a defective instruction after `backend-start` by deriving a run under [recovery](recovery.md), never by restarting. Fix other template files at any time; they take effect at the next launch. Commit and push each fix in the campaign pull request.
