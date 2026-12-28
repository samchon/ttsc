import assert from "node:assert/strict";

import { EvidenceBenchmarkInspection } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkInspection.ts";
import type { ITtscEvidenceBenchmarkCodexHome } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkCodexHome.ts";
import type { ITtscEvidenceBenchmarkInspection } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkInspection.ts";

/**
 * Verifies the order in which a review attempt is judged (#3703).
 *
 * 1. Accept a verdict, and compare every step in its order.
 * 2. Refuse the removal of a measured login.
 * 3. Fail the process, its decision, and the application of the verdict.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner judges every review attempt through this function and passes its real processes.
 * @evidence contracts/testing.md#independent-expectations The judge can read the run root, so no measured login may be there when it starts. The account pays for an attempt that decides nothing.
 * @evidence contracts/testing.md#distinguishing-cases Each failure stops at another step. The tokens stay whenever the process reported them, and the login of the judge leaves each time it was made.
 * @evidence contracts/testing.md#execution-ownership The steps write their names into an array, and no process or folder exists.
 */
export async function test_benchmark_inspection_order_protects_login_and_tokens(): Promise<void> {
  const spent = usage(100);
  const verdict = Buffer.from("{}");
  const judge = async (
    failing: Partial<Record<"measured" | "run" | "apply", string>>,
    result: Partial<EvidenceBenchmarkInspection.IResult>,
  ) => {
    const steps: string[] = [];
    const step = (name: string, failure?: string): void => {
      steps.push(name);
      if (failure !== undefined) throw new Error(failure);
    };
    const home = (
      name: string,
      failure?: string,
    ): ITtscEvidenceBenchmarkCodexHome => ({
      path: name,
      copies: [],
      release: () => step(`release ${name}`, failure),
    });
    const record: ITtscEvidenceBenchmarkInspection = {
      attempt: 1,
      model: "model",
      effort: "high",
      startedAt: "2026-01-01T00:00:00.000Z",
      elapsedMs: 0,
      tokenUsage: usage(0),
      logRelativePath: "",
      stageLogRelativePath: "",
    };
    await EvidenceBenchmarkInspection.judge({
      record,
      measured: [home("cell", failing.measured), home("retry")],
      prepare: () => {
        step("prepare");
        return home("judge");
      },
      run: async (used) => {
        step(`run in ${used.path}`, failing.run);
        return { stdout: "", stderr: "", exitCode: 0, signal: null };
      },
      complete: () => {
        step("complete");
        return { tokenUsage: spent, threadId: "thread", ...result };
      },
      apply: (submitted) => {
        assert.equal(submitted, verdict);
        step("apply", failing.apply);
      },
      elapsedMs: () => 7,
    });
    assert.equal(record.elapsedMs, 7);
    return { steps, record };
  };
  const started = ["release cell", "release retry", "prepare", "run in judge"];

  const accepted = await judge({}, { submitted: verdict });
  assert.deepEqual(accepted.steps, [
    ...started,
    "complete",
    "release judge",
    "apply",
  ]);
  assert.equal(accepted.record.failure, undefined);
  assert.deepEqual(accepted.record.tokenUsage, spent);
  assert.equal(accepted.record.threadId, "thread");

  const kept = await judge({ measured: "EBUSY" }, { submitted: verdict });
  assert.deepEqual(
    kept.steps,
    ["release cell", "release retry"],
    "a judge could read a login",
  );
  assert.equal(kept.record.failure, "EBUSY");
  assert.deepEqual(kept.record.tokenUsage, usage(0));

  const broken = await judge({ run: "ENOENT" }, { submitted: verdict });
  assert.deepEqual(broken.steps, [...started, "release judge"]);
  assert.equal(broken.record.failure, "ENOENT");

  const undecided = await judge({}, { failure: "no decision" });
  assert.deepEqual(undecided.steps, [...started, "complete", "release judge"]);
  assert.equal(undecided.record.failure, "no decision");
  assert.deepEqual(undecided.record.tokenUsage, spent, "tokens were lost");

  const rejected = await judge({ apply: "stale" }, { submitted: verdict });
  assert.equal(rejected.record.failure, "stale");
  assert.deepEqual(rejected.record.tokenUsage, spent, "tokens were lost");
}

function usage(totalTokens: number) {
  return {
    totalTokens,
    inputTokens: totalTokens,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}
