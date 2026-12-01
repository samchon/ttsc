# Operator boundary

These are the operator's limits; a cell's are in [integrity](integrity.md).

Never change, whatever you find:

- under `benchmarks/evidence/template/**`:
  - any `tsconfig.json` or `lint.config.ts`;
  - a `package.json`'s `main`, `exports` or `publishConfig`;
  - a `package.json`'s top-level `types` or an export subpath;
- `benchmarks/evidence/requirements/**`;
- a measured workspace;
- the cell's reasoning, by prompting, advice, weakened gates or subject answers;
- what Plain sees, by showing it Evidence material.

If a frozen file must change, report its file and line and wait for an instruction naming it.

| Path | When to fix it |
| --- | --- |
| `benchmarks/evidence/src/**` | Any time, committed before a resume |
| `benchmarks/evidence/instructions/**` | When no live cell will reach it |
| Other `benchmarks/evidence/template/**` | Any time; affects later launches |

A resume needs a clean descendant of the cell's `benchmarkRevision`. Commit and push each correction in the campaign pull request. Fix a defective instruction after `backend-start` by deriving a run under [recovery](recovery.md), never by restarting.
