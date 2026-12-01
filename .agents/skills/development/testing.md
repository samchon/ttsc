# Testing

## Layers

Test behavior at the layer that owns it, under the [test contracts](../contracts/testing.md).

| Kind            | Location                                               |
| --------------- | ------------------------------------------------------ |
| Go unit         | A `*_test.go` beside its package, one `Test*` per file |
| TypeScript unit | `tests/test-*/src/features/test_<name>.ts`             |
| E2E             | `tests/test-e2e/src/features/test_e2e_*.ts`            |

Each TypeScript unit file exports its `test_<name>` function. Each E2E entry keeps its scenarios under `<package>/scenes/case_*.ts` and its shared inputs under `tests/test-e2e/fixtures/<package>/`. Add a compatible scenario to an existing batch under the [E2E contracts](../contracts/e2e.md).

## Tests

### Cases

Open each case's doc comment with a `Verifies` headline and a short reason, then two to four numbered steps.

### Assertions

Observe through the product's entry points or its own output, and never replace `fs` functions, globals or `process.env` in a test.

Reuse `tests/utils` and the suite's own `internal/`, never another suite's.

### Running

Start with the smallest case that fails. Locally, run only the cases the change affects, all in one invocation:

```powershell
pnpm --filter @ttsc/test-unplugin start --include=x,y
```

Each term selects every case whose name contains it. Run `pnpm build` before a filtered E2E run.

Never run the full suite locally; CI runs it. Never install a toolchain only for a local run.

## CI

Run `pnpm test:units` as its own CI command, because `pnpm test` skips units when Go fails. Never meet the ten-minute job target by dropping cases or splitting jobs.
