import assert from "node:assert/strict";

import { runBenchmarkCommand } from "../../internal/runBenchmarkCommand";

/**
 * Verifies every graph command stops at a mistyped option (#3670).
 *
 * 1. Start each command with an option that no command declares.
 * 2. Compare the error that its operator reads, and name every other command.
 *
 * @evidence contracts/testing.md#behavioral-verification Each case calls the function that the executable calls, with the arguments that a shell passes.
 * @evidence contracts/testing.md#independent-expectations No command declares the option, so it must do no work and name the option.
 * @evidence contracts/testing.md#distinguishing-cases Every command had a parser of its own. One that ignores the option goes on to measure, publish or fail elsewhere.
 * @evidence contracts/testing.md#execution-ownership Each command runs in a thread with its own arguments. The unit guard refuses a process or a write into the checkout, and a thread that ends with such a refusal fails here.
 */
export async function test_benchmark_command_lines_stop_every_graph_command(): Promise<void> {
  const results = await Promise.all(
    [
      "ClaudeAgent",
      "CodexAgent",
      "IndexTime",
      "Manifest",
      "Publisher",
      "ReduceCommand",
      "Runner",
      "Structural",
      "Suite",
      "TraceAnalyzer",
      "TraceAuditor",
    ].map(async (name) => {
      const owner = `TtscBenchmarkGraph${name}`;
      const directory = new URL(
        "../../../../../benchmarks/graph/src/",
        import.meta.url,
      );
      try {
        const result = await runBenchmarkCommand(
          new URL(`${owner}.ts`, directory),
          owner,
          ["--mistyped=1"],
          [new URL("executable", directory).pathname],
        );
        return { name, end: result?.error ?? "no error" };
      } catch (error) {
        // The thread itself failed, as a refused write at its exit does. Its
        // command went on too, and the others still need their verdict.
        return { name, end: String(error) };
      }
    }),
  );
  const continued = results.filter(
    ({ end }) => !/^unknown option --mistyped;/.test(end),
  );
  assert.equal(
    continued.length,
    0,
    continued
      .map(({ name, end }) => `${name} ran with a mistyped option: ${end}`)
      .join("\n"),
  );
}
