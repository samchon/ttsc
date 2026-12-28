import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { AuthoredBackendReview } from "../../internal/AuthoredBackendReview";

/**
 * Verifies a review edit changes the workspace only in the phase that allows
 * it, and that a calibration ends on the sealed bytes (#3856).
 *
 * A correction follows a round with findings. A calibration breaks one file,
 * and the ledger must be able to bring the file back whatever stops the run.
 *
 * 1. Send corrections with one wrong argument at a time, then the three accepted
 *    operations.
 * 2. Send every edit phase in the states that do not allow it.
 * 3. Break a file in a calibration, and look at the state that the runner saves
 *    before and after the write.
 * 4. Restore it wrongly and exactly, and replace an unfinished calibration.
 * 5. Change, delete and bring back a file that every user may write and run, and
 *    compare its mode, which the umask of the process would cut (#3953).
 *
 * @evidence contracts/testing.md#behavioral-verification The case sends the tool calls of the measured agent, and compares the files, the retained edits and what the runner is asked to save.
 * @evidence contracts/testing.md#independent-expectations Answers, file texts and the order of saving are written by hand; a refused request must leave every file as it was.
 * @evidence contracts/testing.md#distinguishing-cases Each refused correction differs in one argument from the accepted one, and the two restores differ in one byte.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspaces. The failing test of a calibration is a process, so its outcome is authored in the retained state.
 */
export async function test_benchmark_review_edits_follow_the_phase_of_the_round(): Promise<void> {
  const failures = new TestFailureLedger();
  await corrections(failures);
  await phases(failures);
  await calibrations(failures);
  await modes(failures);
  failures.throwIfFailed("review edits left their phase");
}

const SOURCE = AuthoredBackendReview.SOURCE;
const TEXT = AuthoredBackendReview.TEXT;
const BROKEN = "before\nNEW\nafter\n";
const STALE = "review_edit_file rejected a stale expectedSha256 precondition.";

/** Builds the accepted replacement of `file`, with some members changed. */
const replace = (
  review: AuthoredBackendReview,
  changed: object = {},
  file: string = SOURCE,
): object => ({
  operation: "replace",
  phase: "correction",
  path: file,
  expectedSha256: review.digest(file),
  replacements: [{ oldText: "OLD", newText: "NEW" }],
  ...changed,
});

async function refuse(
  review: AuthoredBackendReview,
  input: object,
  answer: string,
): Promise<void> {
  const edits = review.ledger.edits.length;
  const texts = AuthoredBackendReview.FILES.map((file) => review.read(file));
  assert.deepEqual(await review.send("review_edit_file", input), {
    success: false,
    texts: [answer],
  });
  assert.deepEqual(
    AuthoredBackendReview.FILES.map((file) => review.read(file)),
    texts,
    "a refused edit changed a file",
  );
  assert.equal(review.ledger.edits.length, edits);
}

async function corrections(failures: TestFailureLedger): Promise<void> {
  const review = new AuthoredBackendReview();
  await review.finishRound("The price has no currency.");
  const created = "packages/backend/src/controllers/Currency.ts";
  const create = { operation: "create", expectedSha256: undefined };
  const incomplete =
    "review_edit_file requires one allowed operation, phase, and path.";
  const replacements =
    "Replace requires 1-32 exact replacements and forbids content.";
  const outside = (file: string): string =>
    `review_edit_file path is outside the authored backend correction scope: ${file}`;
  const digest = (operation: string): string =>
    `${operation} requires an exact lowercase SHA-256 precondition.`;

  const rows: [name: string, changed: object, answer: string][] = [
    ["another operation", { operation: "move" }, incomplete],
    ["another phase", { phase: "final" }, incomplete],
    ["no path", { path: undefined }, incomplete],
    ["a stale digest", { expectedSha256: "0".repeat(64) }, STALE],
    ["no digest", { expectedSha256: undefined }, digest("replace")],
    [
      "an uppercase digest",
      { expectedSha256: review.digest(SOURCE).toUpperCase() },
      digest("replace"),
    ],
    ["no replacement", { replacements: [] }, replacements],
    [
      "33 replacements",
      {
        replacements: Array.from({ length: 33 }, () => ({
          oldText: "OLD",
          newText: "NEW",
        })),
      },
      replacements,
    ],
    [
      "an unknown member of a replacement",
      { replacements: [{ oldText: "OLD", newText: "NEW", all: true }] },
      replacements,
    ],
    ["a replacement with content", { content: "NEW" }, replacements],
    [
      "an equal replacement",
      { replacements: [{ oldText: "OLD", newText: "OLD" }] },
      "Every replacement requires non-empty oldText different from newText.",
    ],
    [
      "an absent text",
      { replacements: [{ oldText: "NONE", newText: "NEW" }] },
      "Replacement oldText must occur exactly once; observed 0.",
    ],
    [
      "a repeated text",
      { replacements: [{ oldText: "\n", newText: ";" }] },
      "Replacement oldText must occur exactly once; observed 3.",
    ],
    [
      "a payload above 1 MiB",
      {
        replacements: [{ oldText: "OLD", newText: "N".repeat(1024 * 1024) }],
      },
      "Replacement payload exceeds the 1 MiB limit.",
    ],
    [
      "a delete with content",
      { operation: "delete", replacements: undefined, content: "" },
      "Delete forbids replacements and content.",
    ],
    [
      "a create over a file",
      { ...create, replacements: undefined, content: "" },
      "review_edit_file create requires an absent target.",
    ],
    [
      "a create without content",
      { ...create, path: created, replacements: undefined },
      "Create requires content and forbids expectedSha256 and replacements.",
    ],
    [
      "a replace of nothing",
      { path: created },
      "replace requires an existing regular file.",
    ],
    [
      "an analysis document",
      { path: "docs/analysis/price.md" },
      outside("docs/analysis/price.md"),
    ],
    [
      "a generated client",
      { path: "packages/backend/src/prisma/client.ts" },
      outside("packages/backend/src/prisma/client.ts"),
    ],
    [
      "a path that climbs out",
      { path: "packages/backend/src/../../../../out.ts" },
      "Invalid backend review path: packages/backend/src/../../../../out.ts",
    ],
    [
      "a folder that does not exist",
      { path: "packages/backend/src/none/Price.ts" },
      "review_edit_file requires an existing parent directory: packages/backend/src/none/Price.ts",
    ],
    [
      "a folder",
      { path: "packages/backend/src/controllers" },
      "review_edit_file target must be a regular file: packages/backend/src/controllers",
    ],
  ];
  for (const [name, changed, answer] of rows)
    await failures.rowAsync(`correction: ${name}`, () =>
      refuse(review, replace(review, changed), answer),
    );

  await failures.rowAsync("correction: the accepted operations", async () => {
    await review.pass("review_edit_file", replace(review));
    assert.equal(review.read(SOURCE), BROKEN);
    await review.pass("review_edit_file", {
      operation: "create",
      phase: "correction",
      path: created,
      content: "currency\n",
    });
    assert.equal(review.read(created), "currency\n");
    await review.pass("review_edit_file", {
      operation: "delete",
      phase: "correction",
      path: created,
      expectedSha256: review.digest(created),
    });
    assert.equal(fs.existsSync(path.join(review.cwd, created)), false);
    assert.deepEqual(
      review.ledger.edits.map((edit) => [
        edit.index,
        edit.operation,
        edit.beforeBytes,
        edit.afterBytes,
      ]),
      [
        [1, "replace", TEXT.length, TEXT.length],
        [2, "create", undefined, 9],
        [3, "delete", 9, undefined],
      ],
    );
  });
  // The review cannot continue without this file, so the edit is taken back.
  await failures.rowAsync("correction: a delete of the scope", async () => {
    const { success } = await review.send("review_edit_file", {
      operation: "delete",
      phase: "correction",
      path: "package.json",
      expectedSha256: review.digest("package.json"),
    });
    assert.equal(success, false);
    assert.equal(review.read("package.json"), TEXT);
    assert.equal(review.ledger.edits.length, 3);
  });
}

async function phases(failures: TestFailureLedger): Promise<void> {
  const none = async (review: AuthoredBackendReview): Promise<void> => {
    // A refused request opens the ledger that the check below reads.
    await review.send("review_start_calibration", {});
  };
  const findings = (review: AuthoredBackendReview): Promise<void> =>
    review.finishRound("The price has no currency.");
  const calibration = async (review: AuthoredBackendReview): Promise<void> => {
    await findings(review);
    await review.pass("review_start_calibration", {});
  };
  const uncalibrated =
    "Call review_start_calibration after the latest completed round before calibration edits.";
  for (const [name, prepare, phase, answer] of [
    [
      "a correction before any round",
      none,
      "correction",
      "Complete and seal a full review round before editing.",
    ],
    [
      "a correction after a clean round",
      (review: AuthoredBackendReview) => review.finishRound(),
      "correction",
      "Correction edits require the latest completed round to contain findings.",
    ],
    [
      "a correction in a calibration",
      calibration,
      "correction",
      "Correction edits are closed after calibration starts; begin the next full round.",
    ],
    [
      "a break without a calibration",
      findings,
      "calibration-break",
      uncalibrated,
    ],
    [
      "a restore without a calibration",
      findings,
      "calibration-restore",
      uncalibrated,
    ],
    [
      "a break in a calibration of an older round",
      async (review: AuthoredBackendReview) => {
        await calibration(review);
        review.ledger.calibrations[0]!.startedAt = "2000-01-01T00:00:00.000Z";
      },
      "calibration-break",
      uncalibrated,
    ],
    [
      "a break of another workspace",
      async (review: AuthoredBackendReview) => {
        await calibration(review);
        review.write("package.json", "changed\n");
      },
      "calibration-break",
      "The workspace no longer matches the sealed calibration baseline.",
    ],
    [
      "a restore before the failing test",
      calibration,
      "calibration-restore",
      "Calibration restore requires a runner-proven failing test.",
    ],
  ] as const)
    await failures.rowAsync(`phase: ${name}`, async () => {
      const review = new AuthoredBackendReview();
      await prepare(review);
      await refuse(review, replace(review, { phase }), answer);
    });
}

async function calibrations(failures: TestFailureLedger): Promise<void> {
  /** Breaks the source in a fresh calibration, with what the runner saved. */
  const broken = async () => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    await review.pass("review_start_calibration", {});
    const saved: [text: string, snapshot: boolean, edits: number][] = [];
    review.onChange = async () => {
      saved.push([
        review.read(SOURCE),
        review.ledger.calibrations.at(-1)!.breakSnapshot !== undefined,
        review.ledger.edits.length,
      ]);
    };
    await review.pass(
      "review_edit_file",
      replace(review, { phase: "calibration-break" }),
    );
    return { review, saved, calibration: review.ledger.calibrations[0]! };
  };

  await failures.rowAsync("calibration: break and restore", async () => {
    const { review, saved, calibration } = await broken();
    // The snapshot is on disk before the file is broken, so a run that dies
    // between the two can still take the break back.
    assert.deepEqual(saved, [
      [TEXT, true, 0],
      [BROKEN, true, 1],
    ]);
    assert.equal(
      calibration.breakSnapshot!.contentBase64,
      Buffer.from(TEXT).toString("base64"),
    );
    calibration.status = "failure-proven";
    const restore = (newText: string, file: string = SOURCE): object =>
      replace(
        review,
        {
          phase: "calibration-restore",
          replacements: [{ oldText: file === SOURCE ? "NEW" : "OLD", newText }],
        },
        file,
      );
    await refuse(
      review,
      restore("NEW", "package.json"),
      `Calibration restore must target the broken file: ${SOURCE}`,
    );
    await refuse(
      review,
      restore("OLd"),
      "Calibration restore did not reproduce the exact sealed manifest.",
    );
    assert.notEqual(calibration.breakSnapshot, undefined);
    await review.pass("review_edit_file", restore("OLD"));
    assert.equal(review.read(SOURCE), TEXT);
    assert.deepEqual(
      [
        calibration.restoreOwner,
        calibration.restoredManifestSha256,
        calibration.breakSnapshot,
      ],
      ["agent", calibration.baselineManifestSha256, undefined],
    );
    await refuse(
      review,
      restore("OLD"),
      "Calibration restore requires exactly one unrestored runner-owned break edit.",
    );
  });

  await failures.rowAsync("calibration: a second break", async () => {
    const { review } = await broken();
    await refuse(
      review,
      replace(review, {
        phase: "calibration-break",
        replacements: [{ oldText: "NEW", newText: "OLD" }],
      }),
      "Exactly one runner-owned calibration break edit is allowed.",
    );
  });

  await failures.rowAsync("calibration: a new one", async () => {
    const { review, calibration } = await broken();
    await review.pass("review_start_calibration", {});
    assert.equal(review.read(SOURCE), TEXT, "the break stayed");
    assert.deepEqual(
      [calibration.status, calibration.restoreOwner],
      ["invalid", "runner"],
    );
    const next = review.ledger.calibrations[1]!;
    assert.deepEqual(
      [next.index, next.status, next.baselineManifestSha256],
      [2, "sealed", calibration.baselineManifestSha256],
    );
  });

  await failures.rowAsync("calibration: a lost snapshot", async () => {
    const { review, calibration } = await broken();
    delete calibration.breakSnapshot;
    await assert.rejects(review.send("review_start_calibration", {}), {
      message:
        "Fatal backend review calibration rollback failure: The calibration break has no durable rollback snapshot.",
    });
    assert.equal(calibration.status, "invalid");
    assert.deepEqual(await review.send("review_start_calibration", {}), {
      success: false,
      texts: [
        "The previous invalid calibration lacks a runner-proven exact rollback; this workspace cannot start another calibration.",
      ],
    });
  });

  // The write fails after the snapshot, so both must be gone again.
  await failures.rowAsync("calibration: a break of the scope", async () => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    await review.pass("review_start_calibration", {});
    const { success } = await review.send("review_edit_file", {
      operation: "delete",
      phase: "calibration-break",
      path: "package.json",
      expectedSha256: review.digest("package.json"),
    });
    assert.equal(success, false);
    assert.equal(review.read("package.json"), TEXT);
    const [calibration] = review.ledger.calibrations;
    assert.deepEqual(
      [calibration!.status, calibration!.breakSnapshot],
      ["sealed", undefined],
    );
  });
}

async function modes(failures: TestFailureLedger): Promise<void> {
  /** Opens `file` to everybody, and returns how to read what is left of it. */
  const open = (review: AuthoredBackendReview, file: string) => {
    const location = path.join(review.cwd, file);
    fs.chmodSync(location, 0o777);
    const read = (): number => fs.statSync(location).mode;
    return { read, expected: read() };
  };
  const remove = (review: AuthoredBackendReview, changed: object): object => ({
    operation: "delete",
    phase: "correction",
    path: SOURCE,
    expectedSha256: review.digest(SOURCE),
    ...changed,
  });

  await failures.rowAsync("mode: a replaced file", async () => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    const mode = open(review, SOURCE);
    await review.pass("review_edit_file", replace(review));
    assert.equal(mode.read(), mode.expected);
  });
  await failures.rowAsync("mode: a refused deletion", async () => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    const mode = open(review, "package.json");
    const { success } = await review.send(
      "review_edit_file",
      remove(review, {
        path: "package.json",
        expectedSha256: review.digest("package.json"),
      }),
    );
    assert.equal(success, false);
    assert.equal(mode.read(), mode.expected);
  });
  await failures.rowAsync("mode: a deletion that is restored", async () => {
    const review = new AuthoredBackendReview();
    await review.finishRound("The price has no currency.");
    await review.pass("review_start_calibration", {});
    const mode = open(review, SOURCE);
    await review.pass(
      "review_edit_file",
      remove(review, { phase: "calibration-break" }),
    );
    review.ledger.calibrations[0]!.status = "failure-proven";
    await review.pass("review_edit_file", {
      operation: "create",
      phase: "calibration-restore",
      path: SOURCE,
      content: TEXT,
    });
    assert.equal(mode.read(), mode.expected);
  });
}
