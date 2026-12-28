import assert from "node:assert/strict";

import { configEvaluatorProcessFailure } from "../../../../../packages/lint/src/internal/configEvaluatorFailure";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies isolated lint-config process failures preserve their real cause.
 *
 * The evaluator writes the child's own output straight to this process's
 * stderr, so by the time a failure is classified the user has already seen
 * whatever the config said. What is left to report is how the process ended,
 * and the three endings are genuinely different: it never launched, something
 * outside killed it, or it ran and chose a non-zero status.
 *
 * Nothing here is bounded. A deadline and an output ceiling both used to live
 * on this path, and both were the compiler deciding — on numbers nobody chose
 * for the machine running the build — that a user's own config had taken too
 * long or said too much. The absence of those branches is part of the contract
 * this pins: a killed evaluation must read as the external kill it is, never as
 * a limit this toolchain imposed.
 *
 * 1. Classify a spawn failure, an external signal, and a non-zero exit.
 * 2. Assert none of them is described as a timeout or an output limit.
 * 3. Assert a clean exit produces no error at all.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored configEvaluatorProcessFailure classifies supplied spawn error, SIGKILL, exit 2 and clean status, asserting the cause text and absence of fabricated timeout or output-limit diagnoses.
 * @evidence contracts/testing.md#independent-expectations Node process outcomes define distinct failure categories; literal ENOENT, SIGKILL and exit-code messages are expected independently of the classifier.
 * @evidence contracts/testing.md#distinguishing-cases Spawn failure, external signal, nonzero and unavailable exit status, and successful exit distinguish all branches. Combined outcomes require spawn errors to precede signals and signals to precede exit codes; output and time limits must never be invented.
 * @evidence contracts/testing.md#execution-ownership This named source unit invokes only the classifier with process-result values, without starting an evaluator or building a host. test_lint_config_evaluator_request_and_every_answer owns the connection of these results to the request.
 */
export function test_config_evaluator_process_failures_are_classified_by_cause(): void {
  const error = Object.assign(new Error("spawnSync node ENOENT"), {
    code: "ENOENT",
  });
  const failures = new TestFailureLedger();
  for (const [name, ending, reason] of [
    ["a failed start", { error }, /failed to spawn ttsx.*ENOENT/],
    ["a signal", { signal: "SIGKILL" }, /killed by signal SIGKILL/],
    ["a status", { status: 2 }, /failed with exit code 2/],
    ["no status", {}, /failed with exit code null/],
    [
      "a failed start before the rest",
      { error, signal: "SIGKILL", status: 2 },
      /failed to spawn ttsx/,
    ],
    [
      "a signal before a status",
      { signal: "SIGKILL", status: 2 },
      /killed by signal SIGKILL/,
    ],
    ["a clean exit", { status: 0 }, undefined],
  ] as const)
    failures.row(name, () => {
      const failure = configEvaluatorProcessFailure(
        { signal: null, status: null, ...ending },
        "/project/lint.config.ts",
      );
      if (reason === undefined) return assert.equal(failure, undefined);
      const message = failure?.message ?? "";
      assert.match(message, reason);
      // A kill this process did not order is reported as what it is. Neither a
      // deadline nor an output ceiling exists to be blamed for it.
      assert.doesNotMatch(message, /timed out|timeout|output limit|MiB/i);
    });
  failures.throwIfFailed("Process endings were classified wrongly.");
}
