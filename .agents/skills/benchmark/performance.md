# Performance benchmark

[The README](../../../benchmarks/performance/README.md) documents the matrix, commands and outputs.

A fixture is its own repository with `legacy`, `ttsc` and `ttsc-lint` branches that differ only in tooling files. `legacy` pins the dashboard's Legacy TypeScript major. Register each fixture in `TtscBenchmarkPerformanceConfiguration.ts`, and keep `type-fest` out of it.

Lint and format exactly the program `tsconfig.json` selects, with no ignore patterns or extra files. Never let raw `tsgo` rows win the headline.

Every pull request compares the last release with the checkout ([README](../../../benchmarks/performance/README.md#comparison-with-the-last-release)). Repair the cause of each measure it calls worse. For one marked `(other CPU)`, compare the PR's value with an earlier run on the same CPU first. Add a lane or a measure there instead of a separate program.

Use `--no-website` for development runs. Publish only from a quiet host with `TTSC_BENCH_REQUIRE_QUIET=1`, then check every fixture row and the host panel in `website/public/benchmark/performance.json`. Merge partial reports only with the README's `merge` command.
