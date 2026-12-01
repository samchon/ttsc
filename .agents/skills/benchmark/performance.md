# Performance benchmark

[The README](../../../benchmarks/performance/README.md) documents the matrix, commands and outputs.

A fixture is its own repository with `legacy`, `ttsc` and `ttsc-lint` branches. The branches share the application source and differ only in tooling files. `legacy` pins the dashboard's Legacy TypeScript major. Register a new fixture in `benchmarks/performance/src/TtscBenchmarkPerformanceConfiguration.ts`.

- Lint and format exactly the program `tsconfig.json` selects.
  - Add no ignore patterns or extra files.
- Keep `type-fest` removed.
- Never let raw `tsgo` rows win the headline.
- Use `--no-website` for development runs.
- Publish only from a quiet host with `TTSC_BENCH_REQUIRE_QUIET=1`.
- Merge partial reports only with the README's `merge` command.

After publishing, check every fixture row and the host panel in `website/public/benchmark/performance.json`.
