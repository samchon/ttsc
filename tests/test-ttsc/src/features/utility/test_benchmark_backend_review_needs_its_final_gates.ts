import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { EvidenceBenchmarkReviewLedger } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkReviewLedger.ts";
import type { ITtscEvidenceBenchmarkReviewCommand } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkReviewLedger.ts";
import { AuthoredBackendReview } from "../../internal/AuthoredBackendReview";

/**
 * Verifies a backend review completes only by gates that the runner ran itself
 * (#3856).
 *
 * After the dry round the runner runs `check-watch` and then `test`, both on
 * the sealed workspace. A generator or gate in the shell of the agent would run
 * beside the runner's own, so it ends the run. A command that only the saved
 * state calls running does not run (#3947).
 *
 * 1. Request commands in the phases and states that do not allow them.
 * 2. Complete a dry review with the two gates, and with one of them wrong.
 * 3. Report native commands of the agent, and compare which ones end the run. A
 *    line break ends a command as `;` does, unless it is quoted, continued or
 *    part of a document (#3949). Codex joins the arguments as a POSIX text, and
 *    the inner text follows the rules of the shell that it names; a gate counts
 *    in a group, a substitution and behind a prefix (#4046).
 *
 * @evidence contracts/testing.md#behavioral-verification The case sends the requests and item notifications that the runner forwards, and compares each verdict.
 * @evidence contracts/testing.md#independent-expectations The table of shell commands is written by hand from what a backend workspace offers; no pattern of the product is used.
 * @evidence contracts/testing.md#distinguishing-cases Wrong gates differ from the right ones in one member, and each forbidden command has an allowed one of nearly the same text.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspaces. The gates are processes, so their outcomes are authored in the retained state and every sent command is refused.
 */
export async function test_benchmark_backend_review_needs_its_final_gates(): Promise<void> {
  const failures = new TestFailureLedger();
  await requests(failures);
  await gates(failures);
  await nativeCommands(failures);
  failures.throwIfFailed("a backend review accepted another proof");
}

type Command = ITtscEvidenceBenchmarkReviewCommand;

/** Authors one command that ran on the workspace of the latest round. */
const ran = (
  review: AuthoredBackendReview,
  command: Command["command"],
  changed: Partial<Command> = {},
): Command => {
  const round = review.ledger.rounds.at(-1)!;
  return {
    index: review.ledger.commands.length + 1,
    command,
    phase: "final",
    callId: "call",
    turnId: "turn",
    startedAt: round.finishedAt!,
    manifestSha256: round.manifestSha256,
    status: "succeeded",
    ...changed,
  };
};

async function requests(failures: TestFailureLedger): Promise<void> {
  const clean = (review: AuthoredBackendReview): Promise<void> =>
    review.finishRound();
  const dry = (review: AuthoredBackendReview): Promise<void> =>
    review.finishDryRound();
  const calibration = async (review: AuthoredBackendReview): Promise<void> => {
    await clean(review);
    await review.pass("review_start_calibration", {});
  };
  const proven = async (review: AuthoredBackendReview): Promise<void> => {
    await calibration(review);
    review.ledger.calibrations[0]!.status = "failure-proven";
  };
  const rows: [
    name: string,
    prepare: (review: AuthoredBackendReview) => Promise<void>,
    input: { command: string; phase: string },
    answer: string,
  ][] = [
    [
      "an unknown command",
      clean,
      { command: "install", phase: "correction" },
      "review_run_backend_command requires one allowed command and phase.",
    ],
    [
      "an unknown phase",
      clean,
      { command: "test", phase: "review" },
      "review_run_backend_command requires one allowed command and phase.",
    ],
    [
      "a correction without findings",
      clean,
      { command: "build-main", phase: "correction" },
      "Correction commands require the latest completed round to contain findings.",
    ],
    [
      "a failing build as the calibration",
      calibration,
      { command: "build-main", phase: "calibration-fail" },
      "Calibration failure proof must run command=test.",
    ],
    [
      "a failing test without a calibration",
      clean,
      { command: "test", phase: "calibration-fail" },
      "Call review_start_calibration before the calibration failure test.",
    ],
    [
      "a failing test without a break",
      calibration,
      { command: "test", phase: "calibration-fail" },
      "The calibration workspace still matches its baseline; break one material reviewed behavior first.",
    ],
    [
      "a passing build as the calibration",
      proven,
      { command: "build-main", phase: "calibration-pass" },
      "Calibration restore proof must run command=test.",
    ],
    [
      "a passing test before the failing one",
      calibration,
      { command: "test", phase: "calibration-pass" },
      "A runner-owned failing calibration test has not been proven.",
    ],
    [
      "a passing test on the broken workspace",
      async (review) => {
        await proven(review);
        review.write(AuthoredBackendReview.SOURCE, "broken\n");
      },
      { command: "test", phase: "calibration-pass" },
      "The calibration workspace does not match the exact sealed baseline.",
    ],
    [
      "a final gate after a clean round",
      clean,
      { command: "check-watch", phase: "final" },
      "Final gates require a current runner-owned dry round.",
    ],
    [
      "a final gate on another workspace",
      async (review) => {
        await dry(review);
        review.write(AuthoredBackendReview.SOURCE, "changed\n");
      },
      { command: "check-watch", phase: "final" },
      "The workspace changed after the dry round.",
    ],
    [
      "the test as the first gate",
      dry,
      { command: "test", phase: "final" },
      "The first final gate must be command=check-watch.",
    ],
    [
      "check-watch twice",
      async (review) => {
        await dry(review);
        review.ledger.commands.push(ran(review, "check-watch"));
      },
      { command: "check-watch", phase: "final" },
      "A successful check-watch must be followed by command=test.",
    ],
    [
      "the test after a failed check-watch",
      async (review) => {
        await dry(review);
        review.ledger.commands.push(
          ran(review, "check-watch", { status: "failed" }),
        );
      },
      { command: "test", phase: "final" },
      "A successful check-watch must be followed by command=test.",
    ],
    [
      "a third gate",
      async (review) => {
        await dry(review);
        review.ledger.commands.push(ran(review, "check-watch"));
        review.ledger.commands.push(ran(review, "test"));
      },
      { command: "test", phase: "final" },
      "The unchanged final check-watch and test sequence is already recorded.",
    ],
  ];
  for (const [name, prepare, input, answer] of rows)
    await failures.rowAsync(`request: ${name}`, async () => {
      const review = new AuthoredBackendReview();
      await prepare(review);
      const { length } = review.ledger.commands;
      assert.deepEqual(await review.send("review_run_backend_command", input), {
        success: false,
        texts: [answer],
      });
      assert.equal(review.ledger.commands.length, length);
    });
}

async function gates(failures: TestFailureLedger): Promise<void> {
  const review = new AuthoredBackendReview();
  const active = new Set<string>();
  const complete = (goal = review.goal): void =>
    EvidenceBenchmarkReviewLedger.assertDry({
      cwd: review.cwd,
      state: review.state,
      goal,
      active,
    });
  const refuse = (message: string): void =>
    assert.throws(() => complete(), { message });

  failures.row("gates: no round", () =>
    refuse("backend-review completed without a runner-owned dry review round."),
  );
  // The runner asks at the end of every Goal, and only two owe a review.
  failures.row("gates: no round of another Goal", () => {
    const goal = (name: string): typeof review.goal => ({
      ...review.goal,
      name,
    });
    complete(goal("backend-start"));
    complete(goal("frontend-start"));
    assert.throws(() => complete(goal("backend-final")), {
      message:
        "backend-final completed without a runner-owned dry review round.",
    });
  });
  await review.finishDryRound();
  const early = "1999-01-01T00:00:00.000Z";
  const missing =
    "backend-review completed without runner-owned unchanged check-watch and test gates after its dry round.";
  const watch = ran(review, "check-watch");
  const test = ran(review, "test");
  for (const [name, commands] of [
    ["none", []],
    ["the test alone", [test]],
    ["the wrong order", [test, watch]],
    ["a failed watch", [{ ...watch, status: "failed" }, test]],
    ["a failed test", [watch, { ...test, status: "failed" }]],
    ["an interrupted test", [watch, { ...test, status: "interrupted" }]],
    ["a watch before the round", [{ ...watch, startedAt: early }, test]],
    ["a test of another phase", [watch, { ...test, phase: "correction" }]],
    ["a test of other files", [watch, { ...test, manifestSha256: "0" }]],
  ] satisfies [string, Command[]][])
    failures.row(`gates: ${name}`, () => {
      review.ledger.commands = commands;
      refuse(missing);
    });
  failures.row("gates: both", () => {
    review.ledger.commands = [watch, test];
    complete();
  });
  failures.row("gates: both after interrupted ones", () => {
    review.ledger.commands = [
      { ...watch, status: "interrupted" },
      watch,
      { ...test, status: "interrupted" },
      test,
    ];
    complete();
  });
  failures.row("gates: both beside a command of the agent", () => {
    active.add("one");
    try {
      refuse(
        "Codex completed backend-review while native commands one remained active.",
      );
    } finally {
      active.clear();
    }
  });
  failures.row("gates: a change after both", () => {
    review.write(AuthoredBackendReview.SOURCE, "changed\n");
    refuse("backend-review changed after its runner-owned dry review round.");
  });
}

async function nativeCommands(failures: TestFailureLedger): Promise<void> {
  const observe = (
    review: AuthoredBackendReview,
    item: object,
    active: Set<string> = new Set(),
    method: "item/started" | "item/completed" = "item/started",
  ): Set<string> => {
    EvidenceBenchmarkReviewLedger.observeNativeCommand({
      cwd: review.cwd,
      state: review.state,
      goal: review.goal,
      method,
      item: { type: "commandExecution", id: "one", ...item },
      active,
    });
    return active;
  };
  const review = new AuthoredBackendReview();
  await review.finishRound();

  for (const command of [
    "git status",
    "pnpm install",
    "pnpm --filter backend why typia",
    "prisma validate",
    "nestia init",
    "node test.js",
    "ttsx src/main.ts",
    "echo 'pnpm test'",
    'pwsh -File "pnpm test"',
    "rg schema packages",
    "git commit -m 'one\npnpm test'",
    "pwsh -Command 'echo one `\npnpm test'",
    "echo one \\\npnpm test",
    "ls # don't\ngit status",
    "ls\n# pnpm test",
    "cat > notes.md <<'EOF'\npnpm test\nEOF\ngit status",
    "pwsh -Command \"Set-Content notes.md @'\nit's\npnpm test\n'@\"",
    "bash check.sh",
    "command -v ttsc",
    "echo '$(pnpm test)' \"\\$(pnpm test)\"",
    "bash -lc \"rg 'x' -e \\\"a|pnpm test b\\\"\"",
    "git commit -m \"$(cat <<'EOF'\nit's (green)\npnpm test\nEOF\n)\"",
    "pwsh -Command 'cd \"C:\\one\\\"; git status \"; pnpm test\"'",
  ])
    failures.row(`native: ${JSON.stringify(command)} is allowed`, () =>
      assert.deepEqual([...observe(review, { command })], ["one"]),
    );
  for (const command of [
    "pnpm test",
    "pnpm run build:prisma",
    "pnpm --filter backend run build:sdk",
    "pnpm -C packages/backend check:watch",
    "npm run lint",
    "yarn format",
    "npx prisma generate",
    "pnpm exec nestia all",
    "node_modules/.bin/ttsc.cmd --noEmit",
    "ttsx src/executable/schema.ts",
    "git status && pnpm build",
    "git status; pnpm schema",
    'pwsh -NoProfile -Command "pnpm test"',
    "cmd.exe /c pnpm build:test",
    "bash -lc 'cd packages/backend && pnpm build:main'",
    "ls\npnpm run test",
    "ls\r\npnpm run test",
    "pnpm run \\\n  test",
    "ls # don't\npnpm test",
    "bash -lc 'ls\npnpm test'",
    "cat > notes.md <<EOF\ntext\nEOF\npnpm test",
    "bash <<EOF\npnpm test\nEOF",
    "echo $((1<<2))\npnpm test",
    "pnpm run --silent test",
    "(pnpm test)",
    "{ pnpm test; }",
    "check() { pnpm test; }; check",
    "echo $(pnpm test)",
    'echo "result: $(pnpm test)"',
    "echo `pnpm test`",
    "cat <<EOF\n$(pnpm test)\nEOF",
    "diff <(pnpm test) expected.log",
    "CI=1 pnpm test",
    "env CI=1 pnpm test",
    "timeout 60s pnpm test",
    "if true; then pnpm test; fi",
    "for i in 1 2; do pnpm test; done",
    "! pnpm test",
    "eval 'pnpm test'",
    "echo it\\'s; pnpm test",
    "bash -lc \"echo it\\\\'s; pnpm test\"",
    "pwsh -Command '$out = pnpm test'",
    "pwsh -Command 'if ($x) { pnpm test }'",
    "pwsh -Command '(pnpm test).Length'",
    "pwsh -Command 'cd \"C:\\one\\\"; pnpm test'",
    'cmd /c "if exist one.txt (pnpm test)"',
  ])
    failures.row(`native: ${JSON.stringify(command)} ends the run`, () =>
      assert.throws(() => observe(review, { command }), {
        message:
          "Backend generators and gates must run through review_run_backend_command, not the native shell.",
      }),
    );

  failures.row("native: a second command beside the first", () => {
    const active = observe(review, { command: "git status" });
    assert.throws(
      () => observe(review, { id: "two", command: "git diff" }, active),
      { message: "Codex started command two while one remained active." },
    );
    observe(review, {}, active, "item/completed");
    observe(review, { id: "two", command: "git diff" }, active);
    assert.deepEqual([...active], ["two"]);
  });
  // The state is a file, so the command of a killed runner still runs in it.
  failures.row("native: a command that a killed runner left", () => {
    review.ledger.commands = [ran(review, "lint", { status: "running" })];
    try {
      assert.deepEqual([...observe(review, { command: "git status" })], ["one"]);
    } finally {
      review.ledger.commands = [];
    }
  });
  failures.row("native: an item that is no command", () =>
    assert.equal(observe(review, { type: "fileChange" }).size, 0),
  );
  failures.row("native: an item without its identity", () => {
    assert.throws(() => observe(review, { id: 1, command: "git status" }), {
      message: "Codex emitted a command without a stable item ID.",
    });
    assert.throws(() => observe(review, {}), {
      message: "Codex emitted a command without exact command text.",
    });
  });

  // The dev server stays up, so it never counts as the running command.
  failures.row("native: the dev server during the review", () =>
    assert.throws(() => observe(review, { command: "pnpm dev" }), {
      message:
        "The resident backend dev server is allowed only after Backend Final proof.",
    }),
  );
  await failures.rowAsync("native: the dev server of the Final", async () => {
    const final = new AuthoredBackendReview("backend-final");
    await final.finishDryRound();
    for (const command of ["pnpm dev", "bash -c 'pnpm run dev'"]) {
      final.ledger.commands = [];
      assert.throws(() => observe(final, { command }), {
        message:
          "backend-final completed without runner-owned unchanged check-watch and test gates after its dry round.",
      });
      final.ledger.commands = [ran(final, "check-watch"), ran(final, "test")];
      assert.equal(observe(final, { command }).size, 0);
    }
  });
  const start = new AuthoredBackendReview("backend-start");
  failures.row("native: a Goal without a review", () =>
    assert.equal(observe(start, { command: "pnpm test" }).size, 0),
  );
}
