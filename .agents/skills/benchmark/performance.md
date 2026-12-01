# Performance benchmark

[The README](../../../benchmarks/performance/README.md) documents the matrix, commands and outputs.

A fixture is its own repository with `legacy`, `ttsc` and `ttsc-lint` branches that differ only in tooling files. `legacy` pins the dashboard's Legacy TypeScript major. Register each fixture in `TtscBenchmarkPerformanceConfiguration.ts`, and keep `type-fest` out of it.

Lint and format exactly the program `tsconfig.json` selects, with no ignore patterns or extra files. Never let raw `tsgo` rows win the headline.

Use `--no-website` for development runs. Publish only from a quiet host with `TTSC_BENCH_REQUIRE_QUIET=1`, then check every fixture row and the host panel in `website/public/benchmark/performance.json`. Merge partial reports only with the README's `merge` command.
