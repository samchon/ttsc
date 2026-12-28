import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { AuthoredBackendReview } from "../../internal/AuthoredBackendReview";

/**
 * Verifies a review round is sealed only after ordered reads of one unchanged
 * workspace (#3856).
 *
 * The runner owns the proof of a backend review, so the ledger must refuse a
 * round whose files were not all read, and must end a run whose files changed
 * under the round.
 *
 * 1. Send the requests of one round in and out of order, and compare each answer.
 * 2. Change a file in each state of a round, and send the next request.
 * 3. Finish a round as dry with a calibration that misses one condition at a time,
 *    and then with the exact one.
 *
 * @evidence contracts/testing.md#behavioral-verification The case sends the tool calls of the measured agent and compares the answer, the retained round and the returned bytes.
 * @evidence contracts/testing.md#independent-expectations The reading order, the counts and every answer are written by hand; the workspace holds a file outside the scope that no answer may name.
 * @evidence contracts/testing.md#distinguishing-cases Refusals keep the round and its reads, a changed file invalidates it, and each condition of a calibration is broken alone.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspaces and the run states, and the ledger starts no process because no request reaches a command.
 */
export async function test_benchmark_review_rounds_count_only_ordered_unchanged_reads(): Promise<void> {
  const failures = new TestFailureLedger();
  await answers(failures);
  await changes(failures);
  await dryRounds(failures);
  failures.throwIfFailed("review rounds left their rule");
}

const EDIT = {
  operation: "replace",
  phase: "correction",
  path: AuthoredBackendReview.SOURCE,
};

async function answers(failures: TestFailureLedger): Promise<void> {
  const outside = new AuthoredBackendReview("backend-start");
  await failures.rowAsync("a Goal without a review", async () =>
    assert.deepEqual(await outside.send("review_start_round", {}), {
      success: false,
      texts: [
        "The backend review ledger is available only during backend-review and backend-final.",
      ],
    }),
  );

  const review = new AuthoredBackendReview();
  review.write("README.md", "no file of the review");
  const [first, second, ...rest] = AuthoredBackendReview.FILES;
  const finish = "review_finish_round";
  const shape =
    "review_finish_round requires result=findings|clean|dry and string findings.";
  const contradiction =
    "A clean or dry round must have zero findings; a findings round must report at least one.";

  // The rows are one conversation: each starts from the state of the last.
  const requests: [
    name: string,
    tool: string,
    input: object,
    answer: string | undefined,
  ][] = [
    [
      "an unknown tool",
      "review_skip",
      {},
      "Unknown review ledger tool: review_skip",
    ],
    [
      "a read without a round",
      "review_read_file",
      { path: first },
      "No runner-owned review round is active.",
    ],
    [
      "a finish without a round",
      finish,
      { result: "clean", findings: [] },
      "No runner-owned review round is active.",
    ],
    [
      "a calibration without a round",
      "review_start_calibration",
      {},
      "Complete and finish one full review round before calibration.",
    ],
    ["the start", "review_start_round", {}, undefined],
    [
      "a second start",
      "review_start_round",
      {},
      "Round 1 is still active at 0/20 reads. Finish it before starting another round.",
    ],
    [
      "a read without a path",
      "review_read_file",
      {},
      "review_read_file requires one string path.",
    ],
    [
      "a read out of order",
      "review_read_file",
      { path: second },
      `Out-of-order review read. Expected exactly ${first}.`,
    ],
    ["the first read", "review_read_file", { path: first }, undefined],
    [
      "a repeated read",
      "review_read_file",
      { path: first },
      `Out-of-order review read. Expected exactly ${second}.`,
    ],
    [
      "a finish after one read",
      finish,
      { result: "clean", findings: [] },
      "The active round has only 1/20 credited reads.",
    ],
    [
      "a calibration in a round",
      "review_start_calibration",
      {},
      "Finish the active runner-owned reading round before calibration.",
    ],
    [
      "a command in a round",
      "review_run_backend_command",
      { command: "test", phase: "correction" },
      "Runner-owned backend commands are forbidden during a reading phase.",
    ],
    [
      "an edit in a round",
      "review_edit_file",
      EDIT,
      "File edits are forbidden during the runner-owned reading phase.",
    ],
    ...[second!, ...rest].map((file): [string, string, object, undefined] => [
      `the read of ${file}`,
      "review_read_file",
      { path: file },
      undefined,
    ]),
    [
      "a read after the last",
      "review_read_file",
      { path: first },
      "Every manifest file is already read. Call review_finish_round.",
    ],
    ["another result", finish, { result: "done", findings: [] }, shape],
    ["no findings", finish, { result: "clean" }, shape],
    [
      "a blank finding",
      finish,
      { result: "findings", findings: ["real", " "] },
      shape,
    ],
    [
      "a clean round with a finding",
      finish,
      { result: "clean", findings: ["real"] },
      contradiction,
    ],
    [
      "a dry round with a finding",
      finish,
      { result: "dry", findings: ["real"] },
      contradiction,
    ],
    [
      "findings without one",
      finish,
      { result: "findings", findings: [] },
      contradiction,
    ],
    [
      "a dry round without a calibration",
      finish,
      { result: "dry", findings: [] },
      "A dry round requires a runner-proven fail-restore-pass calibration against the same scope before this round started.",
    ],
    ["the clean finish", finish, { result: "clean", findings: [] }, undefined],
    [
      "a finish after the finish",
      finish,
      { result: "clean", findings: [] },
      "No runner-owned review round is active.",
    ],
    [
      "a start that skips the calibration",
      "review_start_round",
      {},
      "Round 1 is a clean candidate. Complete fail-restore-pass calibration before starting the qualifying round.",
    ],
  ];
  for (const [name, tool, input, answer] of requests)
    await failures.rowAsync(name, async () => {
      const { success, texts } = await review.send(tool, input);
      if (answer !== undefined)
        assert.deepEqual(
          { success, texts },
          { success: false, texts: [answer] },
        );
      else {
        assert.equal(success, true, texts[0]);
        if (tool === "review_start_round")
          assert.deepEqual(
            texts[0]!.split("\n").slice(-AuthoredBackendReview.FILES.length),
            AuthoredBackendReview.FILES,
          );
        if (tool === "review_read_file")
          assert.equal(texts[1], AuthoredBackendReview.TEXT);
      }
    });
  failures.row("the retained round", () => {
    const [round, ...others] = review.ledger.rounds;
    assert.equal(others.length, 0);
    assert.equal(round!.status, "clean");
    assert.deepEqual(
      round!.reads.map((read) => read.path),
      AuthoredBackendReview.FILES,
    );
  });

  // Findings need no calibration before the next round.
  await failures.rowAsync("the round after findings", async () => {
    const corrected = new AuthoredBackendReview();
    await corrected.finishRound(" The price has no currency. ");
    assert.deepEqual(corrected.ledger.rounds[0]!.findings, [
      "The price has no currency.",
    ]);
    await corrected.pass("review_start_round", {});
    assert.equal(corrected.ledger.rounds[1]!.index, 2);
  });
}

async function changes(failures: TestFailureLedger): Promise<void> {
  const start = (review: AuthoredBackendReview) =>
    review.pass("review_start_round", {});
  const clean = (review: AuthoredBackendReview) => review.finishRound();
  const rows: [
    prepare: (review: AuthoredBackendReview) => Promise<void>,
    tool: string,
    input: object,
    reason: string,
  ][] = [
    [
      start,
      "review_start_round",
      {},
      "The scoped workspace changed before the active round finished.",
    ],
    [
      start,
      "review_read_file",
      { path: AuthoredBackendReview.FILES[0] },
      "The scoped workspace changed during the reading phase.",
    ],
    [
      start,
      "review_edit_file",
      EDIT,
      "The scoped workspace changed before a forbidden reading-phase edit request.",
    ],
    [
      start,
      "review_run_backend_command",
      { command: "test", phase: "correction" },
      "The scoped workspace changed before a forbidden reading-phase backend command.",
    ],
    [
      (review) => review.readRound(),
      "review_finish_round",
      { result: "clean", findings: [] },
      "The scoped workspace changed before the round finished.",
    ],
    [
      clean,
      "review_start_round",
      {},
      "The scoped workspace changed after the round was declared clean.",
    ],
    [
      clean,
      "review_start_calibration",
      {},
      "The scoped workspace changed after the round was declared clean.",
    ],
    [
      (review) => review.finishDryRound(),
      "review_start_round",
      {},
      "The scoped workspace changed after the round was declared dry.",
    ],
  ];
  for (const [prepare, tool, input, reason] of rows)
    await failures.rowAsync(`a change: ${reason}`, async () => {
      const review = new AuthoredBackendReview();
      await prepare(review);
      review.write(AuthoredBackendReview.SOURCE, "changed\n");
      await assert.rejects(review.send(tool, input), {
        message: `Fatal backend review protocol violation: ${reason}`,
      });
      const round = review.ledger.rounds[0]!;
      assert.deepEqual([round.status, round.invalidation], ["invalid", reason]);
      assert.deepEqual(await review.send("review_start_calibration", {}), {
        success: false,
        texts: [
          "Complete a fresh full review round before calibration; the latest round is invalid.",
        ],
      });
      assert.deepEqual(await review.send("review_edit_file", EDIT), {
        success: false,
        texts: [
          "The latest review round is invalid; this benchmark run cannot receive edit credit.",
        ],
      });
    });
}

async function dryRounds(failures: TestFailureLedger): Promise<void> {
  const review = new AuthoredBackendReview();
  await review.readRound();
  const round = review.ledger.rounds[0]!;
  const exact = {
    index: 1,
    startedAt: "2000-01-01T00:00:00.000Z",
    baselineManifestSha256: round.manifestSha256,
    status: "passed" as const,
    failureCommandIndex: 1,
    passCommandIndex: 2,
  };
  const dry = () =>
    review.send("review_finish_round", { result: "dry", findings: [] });
  for (const [name, broken] of [
    ["not passed", { status: "failure-proven" as const }],
    ["of another workspace", { baselineManifestSha256: "0".repeat(64) }],
    ["without its passing command", { passCommandIndex: undefined }],
    ["not older than the round", { startedAt: round.startedAt }],
  ] as const)
    await failures.rowAsync(`a calibration ${name}`, async () => {
      review.ledger.calibrations = [{ ...exact, ...broken }];
      assert.equal((await dry()).success, false);
      assert.equal(round.status, "reading");
    });
  await failures.rowAsync("the exact calibration", async () => {
    review.ledger.calibrations = [exact];
    const { success, texts } = await dry();
    assert.equal(success, true, texts[0]);
    assert.equal(round.status, "dry");
  });
  for (const [tool, input, answer] of [
    [
      "review_start_round",
      {},
      "Round 1 is already dry. Run unchanged final gates and complete the Goal.",
    ],
    [
      "review_start_calibration",
      {},
      "Calibration must precede the qualifying dry round, not follow it.",
    ],
    ["review_edit_file", EDIT, "File edits are forbidden after a dry round."],
  ] as const)
    await failures.rowAsync(`${tool} after the dry round`, async () =>
      assert.deepEqual(await review.send(tool, input), {
        success: false,
        texts: [answer],
      }),
    );
  await failures.rowAsync("the round after a calibration", async () => {
    const calibrated = new AuthoredBackendReview();
    await calibrated.finishRound();
    const { manifestSha256, finishedAt } = calibrated.ledger.rounds[0]!;
    calibrated.ledger.calibrations.push({
      ...exact,
      startedAt: finishedAt!,
      baselineManifestSha256: manifestSha256,
    });
    await calibrated.pass("review_start_round", {});
    assert.equal(calibrated.ledger.rounds.length, 2);
  });
}
