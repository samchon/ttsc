import assert from "node:assert/strict";

import type { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies an emitting watch takes its emit from the resident transform host
 * and runs the one-shot build only when no host answers.
 *
 * Every save of an emitting watch with a transform plugin used to start the
 * one-shot build, which loads the whole project (samchon/ttsc#2312).
 *
 * 1. Emit with a host that answers and require its result without a build.
 * 2. Emit with a host that has no answer and require exactly one build.
 * 3. Emit with a host whose exit is unknown and require the failure, no build.
 * 4. Emit without the option through the synchronous runner, and as a runtime
 *    build with it, and require one build each and no request.
 *
 * @evidence contracts/testing.md#behavioral-verification The cases drive the production WorkspaceTransformPlan.emit through both production runners and count resident requests and one-shot builds.
 * @evidence contracts/testing.md#independent-expectations Each step states its literal request count, build count and the text only one of the two producers writes.
 * @evidence contracts/testing.md#distinguishing-cases An answer, no answer, a rejection, an absent option, emit provenance and a runtime cache select different producers.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this matching export in process; it starts no compiler and writes no file.
 */
export async function test_watch_emit_asks_its_resident_host_first(): Promise<void> {
  const calls = { builds: 0, requests: 0 };
  const result = (stdout: string): TtscBuildResult => ({
    diagnostics: [],
    status: 0,
    stderr: "",
    stdout,
  });
  // An executable transform host keeps the invoking project's own chain.
  const plugin: ITtscLoadedNativePlugin = {
    binary: "host",
    config: { transform: "host" },
    kind: "executable",
    name: "host",
    source: "host",
    stage: "transform",
  };
  const emit = (options: RunBuildOptions) => {
    calls.builds = calls.requests = 0;
    return WorkspaceTransformPlan.emit(
      options,
      {} as ReturnType<typeof BuildExecution.resolveExecutionContext>,
      [plugin],
      {
        build: () => {
          ++calls.builds;
          return result("one-shot");
        },
        load: () => {
          throw new Error("no workspace project is reached");
        },
        sources: () => [],
      },
    );
  };
  const resident =
    (answer: () => TtscBuildResult | undefined) =>
    async (): Promise<TtscBuildResult | undefined> => {
      ++calls.requests;
      await Promise.resolve();
      return answer();
    };
  const answering = resident(() => result("resident"));

  // 1. The host's answer is the emit.
  const answered = await WatchInputPublication.runAsync(
    emit({ residentBuild: answering }),
  );
  assert.equal(answered?.stdout, "resident");
  assert.deepEqual(calls, { builds: 0, requests: 1 });

  // 2. Without an answer the one-shot build owns every output.
  const fallen = await WatchInputPublication.runAsync(
    emit({ residentBuild: resident(() => undefined) }),
  );
  assert.equal(fallen?.stdout, "one-shot");
  assert.deepEqual(calls, { builds: 1, requests: 1 });

  // 3. A host that may still be writing must not race a second emitter.
  await assert.rejects(
    WatchInputPublication.runAsync(
      emit({
        residentBuild: resident(() => {
          throw new Error("host did not exit");
        }),
      }),
    ),
    /host did not exit/,
  );
  assert.deepEqual(calls, { builds: 0, requests: 1 });

  // 4. Synchronous and runtime builds never see the request.
  for (const options of [
    {},
    { forceEmitProvenance: true, residentBuild: answering },
    { residentBuild: answering, runtimeCacheDir: "cache" },
  ] satisfies RunBuildOptions[]) {
    assert.equal(WatchInputPublication.run(emit(options))?.stdout, "one-shot");
    assert.deepEqual(calls, { builds: 1, requests: 0 });
  }
}
