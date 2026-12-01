# Testing

## Cases

Open each case's doc comment with a `Verifies` headline and its reason, then two to four numbered steps.

Observe through the product's entry points or output. Never replace `fs` functions, globals or `process.env` in a test.

Put a Go unit test in a `*_test.go` beside its package, with one `Test*` per file.

## Runs

Start with the smallest failing case. Locally, run only the affected cases, in one invocation per test program. Never install a toolchain only for a local run.

## CI

`pnpm test` skips the TypeScript units when Go fails, so CI also runs `pnpm test:units`. Never meet the ten-minute job target by dropping cases or splitting jobs.
