# Graph benchmark

[The README](../../../benchmarks/graph/README.md) documents fixtures, comparators, prompts, the trace audit and commands.

Keep fixtures outside the checkout. A fixture's `graph` branch uses a `tsconfig.graph.json` that includes tests.

Write prompts as natural questions with no graph guidance. The harness records only counts and durations, never answer text; people judge answers.

- Record each comparator's setup time.
- Count shell reads in a graph arm as measured behavior.
- Exclude only zero-token infrastructure failures.
- Never run two `vscode` cells at once.
- Keep `runs: 1` per cell.
- Use `--reset` only to rebuild the whole dashboard.
- Key published cells in `TtscBenchmarkGraphWebsiteCell.ts` by rendered fields.

## Graph changes

A change to graph logic, its instruction, schema, tool descriptions or runner text re-measures every `ttsc-graph` cell against the published `graph.json`. First diff the old and new tours offline and predict each cell. Then judge each cell on its own.

A cell that loses reduction, adds calls or newly reads files blocks merge until its trace explains the cause and the cause is fixed. Investigate or revert a result that contradicts the prediction.
