import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { InstructionPlan } from "../../../../../benchmarks/evidence/src/run/InstructionPlan.ts";
import type { ITtscEvidenceBenchmarkGoalRecord } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkGoalRecord.ts";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkInstructionPlanEntry.ts";
import type { ITtscEvidenceBenchmarkRunState } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkRunState.ts";
import type { ITtscEvidenceBenchmarkTokenUsage } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkTokenUsage.ts";

/**
 * Verifies a retained Evidence run goes on, and completes, only while its Goals
 * and verdicts fit the plan (#3863).
 *
 * A run is paid work that several processes share through one state file. What
 * a later process accepts here decides which cost and which time a report
 * publishes.
 *
 * 1. Resume runs of both arms at every cursor, and complete them. Do the same with
 *    a run from a checkpoint, whose thread is a fork or a new one, and with a
 *    Goal that an operator warning replaced.
 * 2. Change the plan, the cursor and the Goals, one member at a time. A Goal whose
 *    tokens do not add up ends neither a prefix nor a run.
 * 3. Change the pauses and verdicts of a Plain run, one member at a time.
 *
 * @evidence contracts/testing.md#behavioral-verification The case asks the two questions that the runner asks before it starts a process and before it calls a run completed.
 * @evidence contracts/testing.md#independent-expectations The sequences of both arms are written by hand, and the counters rise by numbers that the case chooses.
 * @evidence contracts/testing.md#distinguishing-cases Every refused state differs from an accepted one in one member, and the row is named after it.
 * @evidence contracts/testing.md#execution-ownership The case is pure and authors every state.
 */
export function test_benchmark_retained_run_fits_its_plan(): void {
  const failures = new TestFailureLedger();
  accepts(failures);
  refusesPlans(failures);
  refusesGoals(failures);
  refusesReviews(failures);
  failures.throwIfFailed("a retained run was judged by another rule");
}

type State = ITtscEvidenceBenchmarkRunState;
type Goal = ITtscEvidenceBenchmarkGoalRecord;
type Entry = ITtscEvidenceBenchmarkInstructionPlanEntry;
type Pause = NonNullable<State["supervisionPauses"]>[number];

const EVIDENCE = [
  "backend-start",
  "backend-review",
  "backend-final",
  "frontend-start",
  "frontend-review",
  "frontend-final",
  "overall-final",
];
const PLAIN = [...EVIDENCE.slice(0, 6), "overall-review", "overall-final"];
const reminded = (count: number): string[] => [
  ...PLAIN.slice(0, 2),
  ...Array.from({ length: count }, (_, i) => `backend-remind-${i + 1}`),
  ...PLAIN.slice(2),
];

const usage = (goals: number): ITtscEvidenceBenchmarkTokenUsage => ({
  totalTokens: goals * 10,
  inputTokens: goals * 8,
  cachedInputTokens: goals * 4,
  cacheWriteInputTokens: goals,
  outputTokens: goals * 2,
  reasoningOutputTokens: goals,
});

const entry = (arm: State["arm"], name: string): Entry => {
  const [scope, step, attempt] = name.split("-") as [
    "backend" | "frontend" | "overall",
    string,
    string?,
  ];
  return {
    name,
    relativePath: `${arm}/${scope}/${step}.md`,
    ...(attempt === undefined
      ? { kind: "base" as const }
      : {
          kind: "review-supplement" as const,
          reviewScope: scope,
          reviewAttempt: Number(attempt),
        }),
  };
};

/** Authors a run whose first `cursor` objectives are done. */
function run(
  arm: State["arm"],
  names: string[],
  cursor: number = names.length,
): State {
  const plan = names.map((name) => entry(arm, name));
  const goals = plan.slice(0, cursor).map(
    ({ name, relativePath }, index): Goal => ({
      index,
      name,
      relativePath,
      prescribedText: name,
      continuationText: "continue",
      objectiveText: `${name}\n\ncontinue`,
      goal: {
        threadId: "thread",
        objective: `${name}\n\ncontinue`,
        status: "complete",
      },
      terminalTurnId: `turn-${index}`,
      terminalTurnCompleted: true,
      threadIdle: true,
      tokenUsageTurnId: `turn-${index}`,
      tokenUsageStart: usage(index),
      tokenUsageEnd: usage(index + 1),
      tokenUsage: usage(1),
      elapsedMs: 1_000,
    }),
  );
  const reviews = goals.filter(
    ({ name }) => arm === "plain" && /review|remind/.test(name),
  );
  return {
    arm,
    sessionId: "thread",
    cliVersion: "1.0.0",
    nextInstructionIndex: goals.length,
    status: "running",
    threadTokenUsage: usage(goals.length),
    goals,
    instructionPlan: plan,
    supervisionPauses: reviews.map(({ name, index }): Pause => {
      const scope = name.split("-")[0] as Pause["scope"];
      const attempt = Number(name.split("-")[2] ?? 0);
      const final = names[index + 1] === `${scope}-final`;
      return {
        scope,
        attempt,
        afterGoal: name,
        goalIndex: index,
        pausedAt: "2026-01-01T00:00:00.000Z",
        resumedAt: "2026-01-01T00:02:00.000Z",
        verdict: {
          scope,
          attempt,
          decision: final ? "pass" : "fail",
          action: final ? "final" : "retry",
          decidedAt: "2026-01-01T00:01:00.000Z",
          goalIndex: index,
          terminalTurnId: `turn-${index}`,
          rationale: "judged",
          verdictRelativePath: "supervision/verdict.json",
          verdictSha256: "0".repeat(64),
          workspace: {
            materialSha256: "0".repeat(64),
            fileCount: 1,
            gitHead: "0".repeat(40),
            gitStatus: "",
          },
        },
      };
    }),
    processes: [
      {
        command: "codex",
        arguments: [],
        elapsedMs: 1_000,
        exitCode: 0,
        signal: null,
      },
    ],
  };
}

/** Moves the counters of a Goal and of all Goals behind it. */
function shift(state: State, from: number, by: number): State {
  for (const goal of state.goals.slice(from)) {
    goal.tokenUsageStart = usage(goal.index + by);
    goal.tokenUsageEnd = usage(goal.index + by + 1);
  }
  state.threadTokenUsage = usage(state.goals.length + by);
  return state;
}

/** Gives the first Goal to the source of the checkpoint that a run began at. */
function derive(state: State): State {
  state.nativeThreadStartInstructionIndex = 1;
  state.checkpoints = [{ name: "backend-start" }] as State["checkpoints"];
  state.goals[0]!.goal!.threadId = "source";
  return state;
}

/** Retains the operator warning that replaced a Goal. */
function warn(state: State, index: number): State {
  state.operatorWarnings = [
    {
      instructionIndex: index,
      instructionName: state.instructionPlan![index]!.name,
      feedback: "Keep the schema.",
      warnedAt: "2026-01-01T00:03:00.000Z",
      verdictRelativePath: "supervision/00-warning.json",
    },
  ];
  return state;
}

const resume = (state: State): void =>
  InstructionPlan.assertResumable(state, state.instructionPlan!);
const complete = (state: State): void =>
  InstructionPlan.assertCompleted(state, state.instructionPlan!);

function accepts(failures: TestFailureLedger): void {
  for (const [arm, names] of [
    ["evidence", EVIDENCE],
    ["plain", PLAIN],
    ["plain", reminded(1)],
    ["plain", reminded(4)],
  ] as const) {
    for (let cursor = 0; cursor <= names.length; ++cursor)
      failures.row(`accepted: ${arm} of ${names.length} at ${cursor}`, () =>
        resume(run(arm, names, cursor)),
      );
    failures.row(`accepted: ${arm} of ${names.length} completed`, () =>
      complete(run(arm, names)),
    );
  }
  const others: [string, (state: State) => State][] = [
    ["a fork of the checkpoint", (state) => derive(state)],
    ["a new thread at the checkpoint", (state) => shift(derive(state), 1, -1)],
    ["a warned Goal", (state) => shift(warn(state, 2), 2, 1)],
    ["a warned first Goal", (state) => shift(warn(state, 0), 0, 1)],
    ["a warned Goal that had spent nothing", (state) => warn(state, 2)],
    [
      "a warned Goal at the start of a fork",
      (state) => shift(warn(derive(state), 1), 1, 1),
    ],
  ];
  for (const [name, change] of others)
    failures.row(`accepted: ${name}`, () => {
      resume(change(run("evidence", EVIDENCE, 3)));
      complete(change(run("evidence", EVIDENCE)));
    });
  failures.row("accepted: the last supplement failed", () => {
    const state = run("plain", reminded(4));
    state.supervisionPauses![4]!.verdict!.decision = "fail";
    resume(state);
  });
  failures.row("accepted: a current Goal behind the done ones", () => {
    const state = run("evidence", EVIDENCE, 3);
    state.nextInstructionIndex = 2;
    resume(state);
  });
  failures.row("accepted: a pause without its verdict", () => {
    const state = run("plain", PLAIN, 2);
    const [pause] = state.supervisionPauses!;
    delete pause!.verdict;
    delete pause!.resumedAt;
    resume(state);
    state.status = "awaiting-review-verdict";
    resume(state);
  });
  failures.row("accepted: a verdict that waits for its resume", () => {
    const state = run("plain", PLAIN, 2);
    state.status = "awaiting-review-verdict";
    delete state.supervisionPauses![0]!.resumedAt;
    resume(state);
  });
  failures.row("accepted: a process that its cleanup ended", () => {
    const state = run("evidence", EVIDENCE);
    Object.assign(state.processes[0]!, {
      exitCode: null,
      signal: "SIGKILL",
      shutdownForced: true,
    });
    complete(state);
  });
}

function refusesPlans(failures: TestFailureLedger): void {
  const base = "Retained benchmark base instruction plan changed.";
  const supplements = "Retained review supplementation plan is invalid.";
  const steps: [string, Partial<Entry>][] = [
    ["a renamed step", { name: "frontend-end" }],
    ["another instruction", { relativePath: "plain/other.md" }],
    ["text on a step", { reviewFeedback: "Add the currency." }],
  ];
  for (const [name, change] of steps)
    failures.row(`plan: ${name}`, () => {
      const state = run("plain", PLAIN, 1);
      Object.assign(state.instructionPlan![5]!, change);
      assert.throws(() => resume(state), { message: base });
    });
  failures.row("plan: a missing step", () => {
    const state = run("plain", PLAIN, 1);
    state.instructionPlan!.pop();
    assert.throws(() => resume(state), { message: base });
  });
  const inserted: [name: string, index: number, supplements: string[]][] = [
    ["a gap in the supplements", 2, ["backend-remind-2"]],
    ["a fifth supplement", 2, reminded(5).slice(2, 7)],
    ["a supplement of another scope", 2, ["frontend-remind-1"]],
    ["a supplement after the Final", 3, ["backend-remind-1"]],
  ];
  for (const [name, index, names] of inserted)
    failures.row(`plan: ${name}`, () => {
      const state = run("plain", PLAIN, 1);
      state.instructionPlan!.splice(
        index,
        0,
        ...names.map((supplement) => entry("plain", supplement)),
      );
      assert.throws(() => resume(state), { message: supplements });
    });
  failures.row("plan: a supplement of the Evidence arm", () => {
    const state = run("evidence", EVIDENCE, 1);
    state.instructionPlan!.splice(2, 0, entry("evidence", "backend-remind-1"));
    assert.throws(() => resume(state), { message: supplements });
  });
}

function refusesGoals(failures: TestFailureLedger): void {
  const shape = "Retained Goals do not match the instruction plan.";
  const resumes: [string, string, (state: State) => unknown][] = [
    ["a negative cursor", shape, (state) => (state.nextInstructionIndex = -1)],
    [
      "a cursor behind the plan",
      shape,
      (state) => (state.nextInstructionIndex = EVIDENCE.length + 1),
    ],
    ["another name", shape, ({ goals }) => (goals[1]!.name = "backend-final")],
    [
      "another instruction",
      shape,
      ({ goals }) => (goals[1]!.relativePath = "evidence/other.md"),
    ],
    ["a Goal twice", shape, ({ goals }) => goals.push(goals[1]!)],
    [
      "a Goal behind the cursor",
      "Retained Goals extend beyond the current cursor.",
      (state) => (state.nextInstructionIndex = 1),
    ],
    [
      "a missing Goal",
      "Retained completed Goal prefix is invalid.",
      ({ goals }) => goals.splice(1, 1),
    ],
  ];
  for (const [name, message, change] of resumes)
    failures.row(`Goals: ${name}`, () => {
      const state = run("evidence", EVIDENCE, 3);
      change(state);
      assert.throws(() => resume(state), { message });
    });

  // A Goal that is not sealed ends neither a prefix nor a run.
  const goal = "Codex retained an invalid completed Goal.";
  const unsealed: [string, (goal: Goal, state: State) => unknown][] = [
    ["status", (goal) => (goal.goal!.status = "active")],
    ["no native Goal", (goal) => (goal.goal = null)],
    [
      "no terminal turn",
      (goal) => (goal.terminalTurnId = goal.tokenUsageTurnId = null),
    ],
    ["turn not completed", (goal) => (goal.terminalTurnCompleted = false)],
    ["thread not idle", (goal) => (goal.threadIdle = false)],
    ["tokens of another turn", (goal) => (goal.tokenUsageTurnId = "other")],
    ["no end of the tokens", (goal) => (goal.tokenUsageEnd = null)],
    [
      "a cost that is no difference",
      (goal) => (goal.tokenUsage = { ...usage(1), outputTokens: 3 }),
    ],
    [
      "a counter that did not rise",
      (goal) =>
        Object.assign(goal, {
          tokenUsageEnd: goal.tokenUsageStart,
          tokenUsage: usage(0),
        }),
    ],
    [
      "a counter that fell",
      (goal) => {
        goal.tokenUsageStart.outputTokens = 5;
        goal.tokenUsage.outputTokens = -1;
      },
    ],
    [
      "a start before the end of the last Goal",
      (goal) =>
        Object.assign(goal, {
          tokenUsageStart: usage(0),
          tokenUsage: usage(2),
        }),
    ],
    [
      "a start after the end of the last Goal",
      (_, state) => shift(state, 1, 1),
    ],
    [
      "a first Goal that starts late",
      (_, { goals }) =>
        Object.assign(goals[0]!, {
          tokenUsageStart: { ...usage(0), inputTokens: 1 },
          tokenUsage: { ...usage(1), inputTokens: 7 },
        }),
    ],
    ["a warning of another Goal", (_, state) => shift(warn(state, 2), 1, 1)],
    [
      "a warned Goal that starts too early",
      (goal, state) => {
        warn(state, 1);
        Object.assign(goal, {
          tokenUsageStart: { ...usage(1), inputTokens: 7 },
          tokenUsage: { ...usage(1), inputTokens: 9 },
        });
      },
    ],
    [
      "a thread that starts at other counters",
      (_, state) => shift(derive(state), 1, 1),
    ],
  ];
  for (const [name, change] of unsealed)
    failures.row(`Goals: ${name}`, () => {
      const prefix = run("evidence", EVIDENCE, 3);
      change(prefix.goals[1]!, prefix);
      assert.throws(() => resume(prefix), {
        message: "Retained completed Goal prefix is invalid.",
      });
      const whole = run("evidence", EVIDENCE);
      change(whole.goals[1]!, whole);
      assert.throws(() => complete(whole), { message: goal });
    });

  const thread = "Codex retained an invalid native thread boundary.";
  const threads: [string, (state: State) => unknown][] = [
    [
      "a thread start without a checkpoint",
      (state) => (state.nativeThreadStartInstructionIndex = 1),
    ],
    [
      "a later thread start",
      (state) => (derive(state).nativeThreadStartInstructionIndex = 2),
    ],
  ];
  for (const [name, change] of threads)
    failures.row(`Goals: ${name}`, () => {
      for (const [ask, cursor] of [
        [resume, 3],
        [complete, EVIDENCE.length],
      ] as const) {
        const state = run("evidence", EVIDENCE, cursor);
        change(state);
        assert.throws(() => ask(state), { message: thread });
      }
    });

  const completions: [string, string, (state: State) => unknown][] = [
    [
      "a cursor before the end",
      "Codex retained an invalid completed cursor.",
      (state) => (state.nextInstructionIndex = 6),
    ],
    [
      "another objective",
      goal,
      ({ goals }) => (goals[3]!.objectiveText = "other"),
    ],
    [
      "another native objective",
      goal,
      ({ goals }) => (goals[3]!.goal!.objective = "other"),
    ],
    [
      "another thread",
      goal,
      ({ goals }) => (goals[3]!.goal!.threadId = "other"),
    ],
    [
      "another total",
      "Codex retained invalid total measurements.",
      (state) => (state.threadTokenUsage = usage(8)),
    ],
    [
      "a failed process",
      "Codex retained an invalid terminal process.",
      ({ processes }) => (processes[0]!.exitCode = 1),
    ],
    [
      "no process",
      "Codex retained an invalid terminal process.",
      ({ processes }) => processes.pop(),
    ],
  ];
  for (const [name, message, change] of completions)
    failures.row(`completion: ${name}`, () => {
      const state = run("evidence", EVIDENCE);
      change(state);
      assert.throws(() => complete(state), { message });
    });
}

function refusesReviews(failures: TestFailureLedger): void {
  const goal = "Plain review pause does not match its completed Goal.";
  const verdict = "Plain review pause lacks its required verdict.";
  const transition = "Plain review verdict transition is invalid.";
  // The run holds the review, one supplement and the Final after it.
  const pauses: [string, string, 0 | 1, Partial<Pause>][] = [
    ["pause scope", goal, 0, { scope: "frontend" }],
    ["pause attempt", goal, 0, { attempt: 1 }],
    ["pause Goal", goal, 0, { goalIndex: 0 }],
    ["pause name", goal, 0, { afterGoal: "backend-start" }],
    ["no verdict on an older pause", verdict, 0, { verdict: undefined }],
    [
      "no verdict on a pause that the run left",
      verdict,
      1,
      { verdict: undefined, resumedAt: undefined },
    ],
    ["a verdict without a resume", transition, 0, { resumedAt: undefined }],
  ];
  for (const [name, message, index, change] of pauses)
    failures.row(`reviews: ${name}`, () => {
      const state = run("plain", reminded(1), 4);
      Object.assign(state.supervisionPauses![index]!, change);
      assert.throws(() => resume(state), { message });
    });
  const verdicts: [string, 0 | 1, Partial<NonNullable<Pause["verdict"]>>][] = [
    ["verdict scope", 0, { scope: "frontend" }],
    ["verdict attempt", 0, { attempt: 1 }],
    ["verdict Goal", 0, { goalIndex: 0 }],
    ["verdict turn", 0, { terminalTurnId: "other" }],
    ["a pass that was repeated", 0, { decision: "pass" }],
    ["text for the cell", 0, { feedback: "Add the currency." }],
    ["a fail that went on", 1, { decision: "fail" }],
    ["a repetition that went on", 1, { decision: "fail", action: "retry" }],
  ];
  for (const [name, index, change] of verdicts)
    failures.row(`reviews: ${name}`, () => {
      const state = run("plain", reminded(1), 4);
      Object.assign(state.supervisionPauses![index]!.verdict!, change);
      assert.throws(() => resume(state), { message: transition });
    });
  failures.row("reviews: a missing pause", () => {
    const state = run("plain", reminded(1), 4);
    state.supervisionPauses!.pop();
    assert.throws(() => resume(state), {
      message: "Plain review boundaries do not match retained pauses.",
    });
  });
  failures.row("reviews: a waiting pause that was resumed", () => {
    const state = run("plain", reminded(1), 3);
    state.status = "awaiting-review-verdict";
    assert.throws(() => resume(state), { message: transition });
  });
  failures.row("reviews: a pause of the Evidence arm", () => {
    const state = run("evidence", EVIDENCE, 2);
    state.supervisionPauses = run("plain", PLAIN, 2).supervisionPauses;
    assert.throws(() => resume(state), {
      message: "Evidence run retained a Plain review decision.",
    });
  });
}
