import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EvidenceBenchmarkSupervision } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkSupervision.ts";
import type { ITtscEvidenceBenchmarkGoalRecord } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkGoalRecord.ts";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkInstructionPlanEntry.ts";
import type { ITtscEvidenceBenchmarkRunState } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkRunState.ts";
import type { ITtscEvidenceBenchmarkSupervisionVerdict } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkSupervisionVerdict.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a review verdict leads only to the objective that it earned (#3856).
 *
 * A Plain cell pauses after each review. A pass, or a fail of the fourth
 * supplement, goes on to the Final of the scope. Every other fail goes on to
 * the next supplement of the same scope, which carries no text of the judge.
 *
 * 1. Resume from verdicts whose retained continuation follows the rule.
 * 2. Break one member of the verdict, the pause, the Goal or the plan at a time.
 * 3. Submit a verdict to an undecided pause with one broken member at a time.
 * 4. Submit verdicts to an exact pause that the rule refuses or that cannot be
 *    retained, and compare the run state before and after each refusal. Then
 *    submit the last one again without the obstacle, and resume (#3872).
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the two functions that the runner calls at a pause and at a resume, with retained verdict files on disk.
 * @evidence contracts/testing.md#independent-expectations The table states each continuation by hand from the rule of the experiment, with four written as a number.
 * @evidence contracts/testing.md#distinguishing-cases Each refused row differs from an accepted one in a single member and is named after it, so a failure names the comparison that is gone.
 * @evidence contracts/testing.md#execution-ownership The case owns the run folder and the states, and starts no process: it gives the identity of the workspace itself.
 */
export function test_benchmark_review_verdict_matches_its_continuation(): void {
  const failures = new TestFailureLedger();
  resumes(failures);
  submits(failures);
  failures.throwIfFailed("review verdicts left their rule");
}

type Pause = NonNullable<
  ITtscEvidenceBenchmarkRunState["supervisionPauses"]
>[number];
type Verdict = ITtscEvidenceBenchmarkSupervisionVerdict;

const WORKSPACE: Verdict["workspace"] = {
  materialSha256: "0".repeat(64),
  fileCount: 1,
  gitHead: "0".repeat(40),
  gitStatus: "",
};

/** The parts of one paused run that a row changes. */
interface Boundary {
  root: string;
  state: ITtscEvidenceBenchmarkRunState;
  pause: Pause;
  goal: ITtscEvidenceBenchmarkGoalRecord;
  plan: ITtscEvidenceBenchmarkInstructionPlanEntry[];
}

const USAGE = {
  totalTokens: 10,
  inputTokens: 8,
  cachedInputTokens: 4,
  cacheWriteInputTokens: 0,
  outputTokens: 2,
  reasoningOutputTokens: 1,
};

const base = (name: string): ITtscEvidenceBenchmarkInstructionPlanEntry => ({
  name,
  relativePath: `plain/${name.replace("-", "/")}.md`,
  kind: "base",
});

const supplement = (
  attempt: number,
): ITtscEvidenceBenchmarkInstructionPlanEntry => ({
  name: `backend-remind-${attempt}`,
  relativePath: "plain/backend/remind.md",
  kind: "review-supplement",
  reviewScope: "backend",
  reviewAttempt: attempt,
});

/** Authors a run that stopped after the backend review or its n-th supplement. */
function paused(attempt: number): Boundary {
  const plan = [
    base("backend-start"),
    base("backend-review"),
    ...Array.from({ length: attempt }, (_, index) => supplement(index + 1)),
    base("backend-final"),
    base("frontend-start"),
  ];
  const index = attempt + 1;
  const goal: ITtscEvidenceBenchmarkGoalRecord = {
    index,
    name: plan[index]!.name,
    relativePath: plan[index]!.relativePath,
    prescribedText: "review",
    continuationText: "continue",
    objectiveText: "review\n\ncontinue",
    goal: { threadId: "thread", status: "complete" },
    terminalTurnId: "turn",
    terminalTurnCompleted: true,
    threadIdle: true,
    tokenUsageTurnId: "turn",
    tokenUsageStart: {
      totalTokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
    },
    tokenUsageEnd: { ...USAGE },
    tokenUsage: { ...USAGE },
    elapsedMs: 1_000,
  };
  const pause: Pause = {
    scope: "backend",
    attempt,
    afterGoal: goal.name,
    goalIndex: index,
    pausedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    root: TestProject.tmpdir("verdict-"),
    pause,
    goal,
    plan,
    state: {
      arm: "plain",
      sessionId: "thread",
      cliVersion: "1.0.0",
      nextInstructionIndex: index + 1,
      status: "awaiting-review-verdict",
      threadTokenUsage: { ...USAGE },
      goals: [goal],
      instructionPlan: plan,
      supervisionPauses: [pause],
      processes: [
        {
          command: "codex",
          arguments: [],
          elapsedMs: 1_000,
          exitCode: 0,
          signal: null,
        },
      ],
    },
  };
}

/** Retains one verdict file, and decides a pause by it. */
function decide(
  root: string,
  pause: Pause,
  decision: Verdict["decision"],
  action: Verdict["action"],
): Verdict {
  const content = JSON.stringify({ decision, rationale: "judged" });
  const verdictRelativePath = `supervision/${pause.scope}-${pause.attempt}.json`;
  fs.mkdirSync(path.join(root, "supervision"), { recursive: true });
  fs.writeFileSync(path.join(root, verdictRelativePath), content);
  return (pause.verdict = {
    scope: pause.scope,
    attempt: pause.attempt,
    decision,
    action,
    decidedAt: "2026-01-01T00:01:00.000Z",
    goalIndex: pause.goalIndex,
    terminalTurnId: "turn",
    rationale: "judged",
    verdictRelativePath,
    verdictSha256: crypto.createHash("sha256").update(content).digest("hex"),
    workspace: WORKSPACE,
  });
}

function resume(boundary: Boundary): void {
  EvidenceBenchmarkSupervision.assertDecided({
    runRoot: boundary.root,
    workspace: boundary.root,
    state: boundary.state,
  });
}

function submit(
  boundary: Boundary,
  submitted: object,
  identify: () => Verdict["workspace"],
): Verdict {
  return EvidenceBenchmarkSupervision.apply(
    {
      runRoot: boundary.root,
      workspace: boundary.root,
      instructionsRoot: boundary.root,
      state: boundary.state,
      submitted: Buffer.from(JSON.stringify(submitted)),
    },
    identify,
  );
}

function resumes(failures: TestFailureLedger): void {
  // `next` replaces the Final that the authored plan holds after the pause.
  const continuations: {
    attempt: number;
    decision: Verdict["decision"];
    action: Verdict["action"];
    next?: ITtscEvidenceBenchmarkInstructionPlanEntry;
    accepted: boolean;
  }[] = [
    { attempt: 0, decision: "pass", action: "final", accepted: true },
    { attempt: 2, decision: "pass", action: "final", accepted: true },
    { attempt: 4, decision: "fail", action: "final", accepted: true },
    { attempt: 3, decision: "fail", action: "final", accepted: false },
    { attempt: 0, decision: "fail", action: "final", accepted: false },
    { attempt: 4, decision: "fail", action: "quality-failed", accepted: true },
    { attempt: 3, decision: "fail", action: "quality-failed", accepted: false },
    {
      attempt: 0,
      decision: "pass",
      action: "final",
      next: base("frontend-final"),
      accepted: false,
    },
    {
      attempt: 0,
      decision: "pass",
      action: "final",
      next: { ...base("backend-final"), kind: "legacy-base" },
      accepted: false,
    },
    {
      attempt: 0,
      decision: "fail",
      action: "retry",
      next: supplement(1),
      accepted: true,
    },
    {
      attempt: 3,
      decision: "fail",
      action: "retry",
      next: supplement(4),
      accepted: true,
    },
    {
      attempt: 0,
      decision: "pass",
      action: "retry",
      next: supplement(1),
      accepted: false,
    },
    { attempt: 0, decision: "fail", action: "retry", accepted: false },
    {
      attempt: 1,
      decision: "fail",
      action: "retry",
      next: supplement(1),
      accepted: false,
    },
    {
      attempt: 1,
      decision: "fail",
      action: "retry",
      next: supplement(3),
      accepted: false,
    },
    {
      attempt: 0,
      decision: "fail",
      action: "retry",
      next: { ...supplement(1), reviewScope: "frontend" },
      accepted: false,
    },
    {
      attempt: 0,
      decision: "fail",
      action: "retry",
      next: { ...supplement(1), reviewFeedback: "Add the currency." },
      accepted: false,
    },
  ];
  for (const { attempt, decision, action, next, accepted } of continuations)
    failures.row(
      `resume: ${decision} of attempt ${attempt}, ${action} to ${next?.name ?? "backend-final"}, ${accepted ? "accepted" : "refused"}`,
      () => {
        const boundary = paused(attempt);
        decide(boundary.root, boundary.pause, decision, action);
        if (next !== undefined)
          boundary.plan[boundary.state.nextInstructionIndex] = next;
        if (accepted) resume(boundary);
        else
          assert.throws(() => resume(boundary), {
            message: "Review verdict does not match its retained continuation.",
          });
      },
    );
  failures.row("resume: a retry whose verdict carries text", () => {
    const boundary = paused(0);
    const verdict = decide(boundary.root, boundary.pause, "fail", "retry");
    verdict.feedback = "Add the currency.";
    boundary.plan[boundary.state.nextInstructionIndex] = supplement(1);
    assert.throws(() => resume(boundary), {
      message: "Review verdict does not match its retained continuation.",
    });
  });

  const members: [string, (boundary: Boundary, verdict: Verdict) => void][] = [
    ["status", ({ state }) => (state.status = "interrupted")],
    ["no pause", ({ state }) => (state.supervisionPauses = [])],
    ["resumed", ({ pause }) => (pause.resumedAt = "2026-01-01T00:02:00.000Z")],
    ["no verdict", ({ pause }) => delete pause.verdict],
    ["no Goal", ({ state }) => (state.goals = [])],
    ["Goal index", ({ goal }, verdict) => (verdict.goalIndex = goal.index = 7)],
    ["Goal name", ({ goal }) => (goal.name = "frontend-review")],
    ["turn not completed", ({ goal }) => (goal.terminalTurnCompleted = false)],
    ["thread not idle", ({ goal }) => (goal.threadIdle = false)],
    ["verdict scope", (_, verdict) => (verdict.scope = "frontend")],
    ["verdict attempt", (_, verdict) => (verdict.attempt = 1)],
    ["verdict Goal", (_, verdict) => (verdict.goalIndex = 0)],
    ["verdict turn", (_, verdict) => (verdict.terminalTurnId = "other")],
  ];
  for (const [name, change] of members)
    failures.row(`resume: ${name}`, () => {
      const boundary = paused(0);
      change(boundary, decide(boundary.root, boundary.pause, "pass", "final"));
      assert.throws(() => resume(boundary), {
        message: "Review-verdict resume lacks an exact retained decision.",
      });
    });

  // The first pause is older than the one that the run resumes from.
  const history: [string, string, (root: string, first: Verdict) => void][] = [
    [
      "a changed file",
      "Retained review verdict changed after decision.",
      (root, first) =>
        fs.appendFileSync(path.join(root, first.verdictRelativePath), " "),
    ],
    [
      "a missing file",
      "Retained review verdict changed after decision.",
      (root, first) => fs.rmSync(path.join(root, first.verdictRelativePath)),
    ],
    [
      "a path outside the run",
      "Review verdict escapes its retained run.",
      (_, first) => (first.verdictRelativePath = "../verdict.json"),
    ],
    [
      "an absolute path",
      "Review verdict path must be relative.",
      (root, first) =>
        (first.verdictRelativePath = path.join(
          root,
          first.verdictRelativePath,
        )),
    ],
  ];
  for (const [name, message, change] of history)
    failures.row(`resume: ${name} of an older verdict`, () => {
      const boundary = paused(1);
      const older: Pause = {
        ...boundary.pause,
        attempt: 0,
        afterGoal: "backend-review",
        goalIndex: 1,
      };
      const first = decide(boundary.root, older, "fail", "retry");
      boundary.state.supervisionPauses!.unshift(older);
      decide(boundary.root, boundary.pause, "pass", "final");
      resume(boundary);
      change(boundary.root, first);
      assert.throws(() => resume(boundary), { message });
    });
}

function submits(failures: TestFailureLedger): void {
  const refuse = (
    boundary: Boundary,
    submitted: object,
    message: string,
    identify = (): Verdict["workspace"] => {
      throw new Error("the workspace was read");
    },
  ): void => {
    const before = structuredClone(boundary.state);
    assert.throws(() => submit(boundary, submitted, identify), { message });
    assert.deepEqual(boundary.state, before, "a refusal changed the run");
  };

  const members: [string, (boundary: Boundary) => void][] = [
    ["arm", ({ state }) => (state.arm = "evidence")],
    ["no session", ({ state }) => delete state.sessionId],
    ["no version", ({ state }) => delete state.cliVersion],
    ["status", ({ state }) => (state.status = "running")],
    ["no plan", ({ state }) => delete state.instructionPlan],
    ["no pause", ({ state }) => (state.supervisionPauses = [])],
    ["pause scope", ({ pause }) => (pause.scope = "frontend")],
    ["pause attempt", ({ pause }) => (pause.attempt = 1)],
    ["resumed", ({ pause }) => (pause.resumedAt = "2026-01-01T00:02:00.000Z")],
    [
      "already decided",
      ({ root, pause }) => decide(root, pause, "pass", "final"),
    ],
    ["no Goal", ({ state }) => (state.goals = [])],
    ["pause Goal", ({ pause }) => (pause.goalIndex = 0)],
    ["earlier Goal", ({ goal, pause }) => (goal.index = pause.goalIndex = 0)],
    ["pause name", ({ pause }) => (pause.afterGoal = "backend-start")],
    [
      "planned name",
      ({ goal, pause }) => (goal.name = pause.afterGoal = "backend-start"),
    ],
    ["planned path", ({ goal }) => (goal.relativePath = "plain/other.md")],
    ["Goal thread", ({ goal }) => (goal.goal!.threadId = "other")],
    ["Goal status", ({ goal }) => (goal.goal!.status = "active")],
    [
      "no turn",
      ({ goal }) => (goal.terminalTurnId = goal.tokenUsageTurnId = null),
    ],
    ["turn not completed", ({ goal }) => (goal.terminalTurnCompleted = false)],
    ["thread not idle", ({ goal }) => (goal.threadIdle = false)],
    ["token turn", ({ goal }) => (goal.tokenUsageTurnId = "other")],
    ["no token end", ({ goal }) => (goal.tokenUsageEnd = null)],
    ["no process", ({ state }) => (state.processes = [])],
    ["exit code", ({ state }) => (state.processes[0]!.exitCode = 1)],
    ["signal", ({ state }) => (state.processes[0]!.signal = "SIGKILL")],
  ];
  for (const [name, change] of members)
    failures.row(`submit: ${name}`, () => {
      const boundary = paused(0);
      change(boundary);
      refuse(
        boundary,
        { decision: "pass", rationale: "judged" },
        "Run is not an exact undecided Plain review boundary.",
      );
    });

  // These answers come after the boundary check, so they prove it passed.
  const verdicts: [string, object, string][] = [
    [
      "an empty rationale",
      { decision: "pass", rationale: " \n" },
      "Review verdict rationale cannot be empty.",
    ],
    [
      "text for the cell",
      { decision: "fail", rationale: "judged", feedback: "Add the currency." },
      "A review verdict cannot inject text into the cell.",
    ],
    ["a list", [], "Review verdict must be a JSON object."],
    [
      "another decision",
      { decision: "maybe", rationale: "judged" },
      "Review verdict JSON has an invalid shape.",
    ],
    [
      "no rationale",
      { decision: "pass" },
      "Review verdict JSON has an invalid shape.",
    ],
    [
      "an unknown member",
      { decision: "pass", rationale: "judged", score: 1 },
      "Review verdict JSON has an invalid shape.",
    ],
  ];
  for (const attempt of [0, 4])
    for (const [name, submitted, message] of verdicts)
      failures.row(`submit: ${name} after attempt ${attempt}`, () =>
        refuse(paused(attempt), submitted, message),
      );
  failures.row("submit: a process that only its cleanup had to end", () => {
    const boundary = paused(0);
    boundary.state.processes[0] = {
      ...boundary.state.processes[0]!,
      exitCode: null,
      signal: "SIGKILL",
      shutdownForced: true,
    };
    refuse(
      boundary,
      { decision: "pass", rationale: "" },
      "Review verdict rationale cannot be empty.",
    );
  });
  failures.row("submit: a plan without the Final after the pause", () => {
    const boundary = paused(0);
    boundary.plan.splice(boundary.state.nextInstructionIndex, 1);
    refuse(
      boundary,
      { decision: "pass", rationale: "judged" },
      "Review verdict does not precede its matching Final.",
    );
  });

  const steps: [number, Verdict["decision"], Verdict["action"]][] = [
    [0, "pass", "final"],
    [0, "fail", "retry"],
    [3, "fail", "retry"],
    [4, "fail", "final"],
  ];
  for (const [attempt, decision, action] of steps)
    failures.row(`submit: ${decision} of attempt ${attempt}, retained`, () => {
      const boundary = paused(attempt);
      const { root, pause, plan } = boundary;
      for (const file of ["backend/review.md", "backend/remind.md"])
        instruct(root, file);
      instruct(root, "continue.md");
      const submitted = { decision, rationale: "judged" };
      const file = path.join(
        root,
        `supervision/00-backend-${attempt}-verdict.json`,
      );

      refuse(boundary, submitted, "the workspace was read");
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, "{}");
      refuse(
        boundary,
        submitted,
        "A different review verdict already occupies this boundary.",
        () => WORKSPACE,
      );
      fs.rmSync(file);

      const next = [...plan];
      if (action === "retry")
        next.splice(attempt + 2, 0, supplement(attempt + 1));
      const verdict = submit(boundary, submitted, () => WORKSPACE);
      assert.equal(verdict.action, action);
      assert.equal(pause.verdict, verdict);
      assert.deepEqual(plan, next);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), submitted);
      resume(boundary);
    });
}

function instruct(root: string, file: string): void {
  const target = path.join(root, "plain", file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${file}\n`);
}
