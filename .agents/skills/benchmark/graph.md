# Graph benchmark

[The README](../../../benchmarks/graph/README.md) documents fixtures, comparators, prompts, the trace audit and commands.

## Fixtures and prompts

Keep fixtures outside the checkout under plain project names, such as `vue@graph`. A fixture's `graph` branch uses a `tsconfig.graph.json` that includes tests.

Write prompts as natural questions with no hidden graph guidance. People judge answer quality. The harness records only numbers, such as tokens, calls, reads and durations, never answer text.

## Runs

- Record each comparator's setup time.
- Count shell reads in a graph arm as measured behavior.
- Exclude only zero-token infrastructure failures.
- Never run two `vscode` cells at once.
- Keep `runs: 1` per cell.
- Use `--reset` only to rebuild the whole dashboard.
- Key published cells in `TtscBenchmarkGraphWebsiteCell.ts` by rendered fields.

## Measuring a graph change

A change to graph logic, its instruction, schema, tool descriptions or runner text re-measures every `ttsc-graph` cell against the published `graph.json`.

1. Diff the old and new tours offline and predict each cell.
2. Judge each cell on its own.
3. Block merge on a cell that loses reduction, adds calls or newly reads files.
   - Its trace must explain the cause, and the cause must be fixed.
4. Investigate or revert a result that contradicts the prediction.
