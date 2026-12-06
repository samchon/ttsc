import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { TestExecutor } from "../../utils/src/TestExecutor";
import { assertScenarioOwnership } from "./batch/assertScenarioOwnership";

// Immutable consumers finish before the editor changes source bytes. Each file
// owns its explicit DAG consumers; webpack includes two real hosts. No legacy scenario discovery remains.
const batches = [
  "runtime",
  "vite",
  "esbuild",
  "webpack",
  "bun",
  "metro",
  "evidence",
  "graph",
  "lsp",
  "scenarios",
] as const;
if (process.argv.some((argument) => argument.startsWith("--package=")))
  throw new Error("The shared DAG suite runs the shared boundary DAG together");

const boundaryOption = "--boundary-cell=";
const boundary = process.argv.find((argument) =>
  argument.startsWith(boundaryOption),
);
if (boundary !== undefined) {
  const { runCandidateBoundaries } =
    await import("./batch/runCandidateBoundaries");
  try {
    await runCandidateBoundaries(boundary.slice(boundaryOption.length));
  } catch (error) {
    // Node prints an uncaught error two levels deep, which hides each case's
    // own assertion below the cell and coverage aggregates.
    console.error(util.inspect(error, { depth: Infinity }));
    process.exitCode = 1;
  }
} else {
  const entries = batches.map((name) =>
    path.join(import.meta.dirname, "features", `test_e2e_${name}_batch.ts`),
  );
  const inventory = assertScenarioOwnership(import.meta.dirname, entries);
  if (process.argv.includes("--ownership-inventory")) {
    console.log(JSON.stringify(inventory, null, 2));
  } else {
    const trace = process.env.TTSC_E2E_TRACE;
    if (
      trace &&
      path.isAbsolute(trace) &&
      fs.statSync(trace, { throwIfNoEntry: false })?.isDirectory()
    )
      fs.writeFileSync(
        path.join(trace, "legacy-scenario-inventory.json"),
        JSON.stringify(inventory, null, 2) + "\n",
      );
    const { BatchWorkspace } = await import("./batch/BatchWorkspace");
    await TestExecutor.main({
      location: process.argv.includes("--installation")
        ? [entries[0]!]
        : entries,
    });
    if (!process.exitCode) await BatchWorkspace.close();
  }
}
