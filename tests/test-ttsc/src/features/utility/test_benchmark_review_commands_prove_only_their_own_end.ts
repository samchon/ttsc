import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";

import { EvidenceBenchmarkReviewLedger } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkReviewLedger.ts";
import type { ITtscEvidenceBenchmarkReviewCommand } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkReviewLedger.ts";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredBackendReview } from "../../internal/AuthoredBackendReview";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies a command of the backend review proves only what it did by itself,
 * and that one which the runner ended lets the run go on (#3946, #3947,
 * #3948).
 *
 * A test that `taskkill` ended has the exit code of a failed one. A process
 * that left the tree keeps the output open after the end of the command.
 *
 * 1. End the failing test of a calibration by itself, with the run, at both limits
 *    and by a signal, and compare what the calibration keeps.
 * 2. End commands whose output stays open, or whose end the system refuses.
 * 3. Run the final gates with reports of the watcher, and interrupt both.
 * 4. Refuse the start and the save, and send a native command beside a running
 *    one and after it.
 *
 * @evidence contracts/testing.md#behavioral-verification The case sends the requests that the runner forwards, and compares the answers, the retained state and what a later request is allowed to do.
 * @evidence contracts/testing.md#independent-expectations Exit code 1 without a signal is what taskkill leaves by its documentation, and the reports of the watcher are written as TypeScript prints them.
 * @evidence contracts/testing.md#distinguishing-cases The same exit code comes once from the test and once from the runner. A watcher ends with a clean report, with errors and without a report.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspaces, the commands and their ends, and it ends every period itself. It starts no process.
 */
export async function test_benchmark_review_commands_prove_only_their_own_end(): Promise<void> {
  const failures = new TestFailureLedger();
  await calibrations(failures);
  await heldOutputs(failures);
  await gates(failures);
  await active(failures);
  failures.throwIfFailed("a review command proved what it did not do");
}

type Command = ITtscEvidenceBenchmarkReviewCommand;

const SOURCE = AuthoredBackendReview.SOURCE;
const TEXT = AuthoredBackendReview.TEXT;
const HELD =
  "The command was ended, but it or a process it started still holds its output.";

/** Ends a command as `taskkill /F` does. */
const kill = (command: AuthoredHostProcess): undefined => void command.exit(1);

/**
 * Lets the review run one authored command.
 *
 * @param begin What the command does once it runs.
 * @param end What the system does when the runner ends the command.
 */
function host(
  review: AuthoredBackendReview,
  begin: (command: AuthoredHostProcess) => void,
  end: (command: AuthoredHostProcess) => Error | undefined = kill,
): AuthoredHostProcess {
  const command = new AuthoredHostProcess(
    { deaf: true },
    { args: [], binary: "pnpm", options: {} },
  );
  review.host = {
    start: async () => {
      setImmediate(() => begin(command));
      return StartedChild.start(() => command as unknown as ChildProcess);
    },
    end: () => end(command),
  };
  return command;
}

const send = (
  review: AuthoredBackendReview,
  command: Command["command"],
  phase: Command["phase"],
): Promise<{ success: boolean; texts: string[] }> =>
  review.send("review_run_backend_command", { command, phase });

/** Ends the run while the command runs. */
const abort = (review: AuthoredBackendReview): (() => void) => {
  const controller = new AbortController();
  review.signal = controller.signal;
  return () => controller.abort();
};

/** Brings a review to the failing test of its calibration. */
async function broken(): Promise<AuthoredBackendReview> {
  const review = new AuthoredBackendReview();
  await review.finishRound();
  await review.pass("review_start_calibration", {});
  await review.pass("review_edit_file", {
    operation: "replace",
    phase: "calibration-break",
    path: SOURCE,
    expectedSha256: review.digest(SOURCE),
    replacements: [{ oldText: "OLD", newText: "NEW" }],
  });
  return review;
}

async function calibrations(failures: TestFailureLedger): Promise<void> {
  const rows: [
    name: string,
    begin: (command: AuthoredHostProcess, stop: () => void) => void,
    expected: [
      status: Command["status"],
      calibration: string,
      restored: boolean,
    ],
    period?: number,
  ][] = [
    [
      "a test that fails",
      (command) => command.exit(1),
      ["expected-failure", "failure-proven", false],
    ],
    [
      "a test that the end of the run ended",
      (_command, stop) => stop(),
      ["interrupted", "sealed", false],
    ],
    [
      "a test that passes",
      (command) => command.exit(0),
      ["failed", "invalid", true],
    ],
    [
      "a test that a signal ended",
      (command) => command.exit("SIGSEGV"),
      ["failed", "invalid", true],
    ],
    [
      "a test that writes too much",
      (command) => void command.stdout.write(Buffer.alloc(4_194_305, "x")),
      ["failed", "invalid", true],
    ],
    [
      "a test without an end",
      () => {},
      ["timed-out", "invalid", true],
      300_000,
    ],
  ];
  for (const [name, begin, expected, period] of rows)
    await failures.rowAsync(`calibration: ${name}`, async () => {
      const review = await broken();
      const stop = abort(review);
      host(review, (command) => begin(command, stop));
      const answer = send(review, "test", "calibration-fail");
      if (period !== undefined) await expireTimer(period);
      const { success } = await answer;
      const { status } = review.ledger.commands[0]!;
      assert.deepEqual(
        [
          status,
          review.ledger.calibrations[0]!.status,
          review.read(SOURCE) === TEXT,
        ],
        expected,
      );
      assert.equal(success, status === "expected-failure");
    });

  await failures.rowAsync("calibration: again after the run", async () => {
    const review = await broken();
    host(review, abort(review));
    await send(review, "test", "calibration-fail");
    review.signal = undefined;
    host(review, (command) => command.exit(1));
    await send(review, "test", "calibration-fail");
    assert.deepEqual(
      review.ledger.commands.map(({ status }) => status),
      ["interrupted", "expected-failure"],
    );
    assert.equal(review.ledger.calibrations[0]!.failureCommandIndex, 2);
  });
}

async function heldOutputs(failures: TestFailureLedger): Promise<void> {
  for (const [name, end, exitCode, lines] of [
    [
      "a process that left the tree",
      (command) => {
        command.exitCode = 1;
        command.emit("exit", 1, null);
        return undefined;
      },
      1,
      ["half a build", HELD],
    ],
    [
      "a refused end",
      () => new Error("taskkill: Access is denied."),
      null,
      ["half a build", "taskkill: Access is denied.", HELD],
    ],
  ] satisfies [
    name: string,
    end: (command: AuthoredHostProcess) => Error | undefined,
    exitCode: number | null,
    lines: string[],
  ][])
    await failures.rowAsync(`held output: ${name}`, async () => {
      const review = new AuthoredBackendReview();
      await review.finishRound("The price has no currency.");
      const command = host(
        review,
        (self) => void self.stdout.write("half a build"),
        end,
      );
      const answer = send(review, "build-sdk", "correction");
      await expireTimer(600_000);
      await expireTimer(5_000);
      const { success, texts } = await answer;
      const entry = review.ledger.commands[0]!;
      assert.deepEqual(
        [success, entry.status, entry.exitCode, command.stdout.destroyed],
        [false, "timed-out", exitCode, true],
      );
      const answered = texts[0]!.split("\n");
      assert.deepEqual(
        lines.filter((line) => !answered.includes(line)),
        [],
      );
    });
}

async function gates(failures: TestFailureLedger): Promise<void> {
  const report =
    (...chunks: string[]) =>
    (command: AuthoredHostProcess): void => {
      for (const chunk of chunks) command.stdout.write(chunk);
    };
  const clean = report(
    "1:36:02 AM - Found 0 err",
    "ors. Watching for file changes.\r\n",
  );
  for (const [name, begin, status, round] of [
    ["a clean watcher", clean, "succeeded", "dry"],
    [
      "a watcher with an error",
      report("1:36:02 AM - Found 1 error. Watching for file changes.\n"),
      "failed",
      "invalid",
    ],
    [
      "a watcher that ends without a report",
      (command) => command.exit(0),
      "failed",
      "invalid",
    ],
  ] satisfies [
    name: string,
    begin: (command: AuthoredHostProcess) => void,
    status: Command["status"],
    round: string,
  ][])
    await failures.rowAsync(`gates: ${name}`, async () => {
      const review = new AuthoredBackendReview();
      await review.finishDryRound();
      host(review, begin);
      await send(review, "check-watch", "final");
      assert.deepEqual(
        [review.ledger.commands[0]!.status, review.ledger.rounds[0]!.status],
        [status, round],
      );
    });

  await failures.rowAsync("gates: both interrupted once", async () => {
    const review = new AuthoredBackendReview();
    await review.finishDryRound();
    for (const [command, begin] of [
      ["check-watch", clean],
      ["test", (self) => self.exit(0)],
    ] satisfies [
      Command["command"],
      (command: AuthoredHostProcess) => void,
    ][]) {
      host(review, abort(review));
      await send(review, command, "final");
      review.signal = undefined;
      host(review, begin);
      await send(review, command, "final");
    }
    assert.deepEqual(
      review.ledger.commands.map(({ status }) => status),
      ["interrupted", "succeeded", "interrupted", "succeeded"],
    );
    EvidenceBenchmarkReviewLedger.assertDry({
      cwd: review.cwd,
      state: review.state,
      goal: review.goal,
      active: new Set(),
    });
  });

  await failures.rowAsync("gates: one that a killed runner left", async () => {
    const review = new AuthoredBackendReview();
    EvidenceBenchmarkReviewLedger.resume(review.state);
    await review.finishDryRound();
    host(review, abort(review));
    await send(review, "check-watch", "final");
    const [left] = review.ledger.commands;
    left!.status = "running";
    review.signal = undefined;
    host(review, clean);
    assert.equal((await send(review, "check-watch", "final")).success, false);
    EvidenceBenchmarkReviewLedger.resume(review.state);
    assert.equal(left!.status, "interrupted");
    assert.equal((await send(review, "check-watch", "final")).success, true);
  });
}

async function active(failures: TestFailureLedger): Promise<void> {
  const observe = (review: AuthoredBackendReview): void =>
    EvidenceBenchmarkReviewLedger.observeNativeCommand({
      cwd: review.cwd,
      state: review.state,
      goal: review.goal,
      method: "item/started",
      item: { type: "commandExecution", id: "one", command: "git status" },
      active: new Set(),
    });
  const correcting = async (): Promise<AuthoredBackendReview> => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    return review;
  };

  await failures.rowAsync("active: a native command beside it", async () => {
    const review = await correcting();
    let refusal: unknown;
    host(review, (command) => {
      try {
        observe(review);
      } catch (error) {
        refusal = error;
      }
      command.exit(0);
    });
    assert.equal((await send(review, "lint", "correction")).success, true);
    assert.equal(
      (refusal as Error | undefined)?.message,
      "Codex started native command one while runner-owned backend command 1 remained active.",
    );
    observe(review);
  });

  await failures.rowAsync("active: a refused start", async () => {
    const review = await correcting();
    review.host = {
      start: () => Promise.reject(new Error("spawn EMFILE")),
      end: () => undefined,
    };
    await assert.rejects(send(review, "lint", "correction"), {
      message: "spawn EMFILE",
    });
    assert.equal(review.ledger.commands[0]!.status, "interrupted");
    observe(review);
  });

  await failures.rowAsync("active: a process id that is not saved", async () => {
    const review = await correcting();
    let saves = 0;
    review.onChange = async () => {
      if (++saves === 2) throw new Error("the disk is full");
    };
    const command = host(review, () => {});
    await assert.rejects(send(review, "lint", "correction"), {
      message: "the disk is full",
    });
    assert.deepEqual(
      [review.ledger.commands[0]!.status, command.running],
      ["interrupted", false],
    );
    observe(review);
  });
}
