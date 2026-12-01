# Tests

`tests/` holds one test program per package, named `test-<package>`, and the shared `utils`. A program runs every `test_*.ts` file under its `src/features/`. `test-e2e` holds the E2E tests. Go unit tests live beside their packages. How a case is written and run belongs to [testing](../.agents/skills/development/testing.md).

## Cases

Export `test_<name>` from `src/features/**/test_<name>.ts`. An E2E entry, `test_e2e_*.ts`, keeps its scenarios in `<package>/scenes/case_*.ts` and its inputs in `fixtures/<package>/`. Add a compatible scenario to an existing batch.

Reuse `utils` and the program's own `internal/`, never another program's.

## Runs

`--include` and `--exclude` select files whose names contain any listed term:

```powershell
pnpm --filter @ttsc/test-unplugin start --include=x,y
```

Run `pnpm build` before an E2E run.
