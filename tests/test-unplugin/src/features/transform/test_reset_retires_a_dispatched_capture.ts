import assert from "node:assert/strict";

import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies that reset ends delivery while a dispatched compile finishes
 * (#3462).
 *
 * 1. Hold a compiler request and take the cache's pending generation.
 * 2. Reset the session, finish the compile and inspect both promises.
 * 3. Check that the retired generation lost its trackers and cache slot.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual cache and delivery await the same supplied compiler.
 * @evidence contracts/testing.md#independent-expectations The gate determines dispatch and the authored compiler returns success.
 * @evidence contracts/testing.md#distinguishing-cases An aborted delivery and a completed capture have different owners.
 * @evidence contracts/testing.md#execution-ownership The test owns the project, compiler gate and cache, and releases them on failure.
 */
export async function test_reset_retires_a_dispatched_capture(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  project.answer = async () => {
    started.resolve();
    await finish.promise;
    return project.compiled();
  };
  try {
    const delivery = project.request("a.ts");
    await started.promise;
    const [capture] = project.cache.values();
    assert.ok(capture);
    resetTtscTransformCache(project.cache);
    finish.resolve();
    const [retired, request] = await Promise.allSettled([capture, delivery]);
    assert.equal(retired.status, "fulfilled", "discarded a dispatched result");
    assert.equal(retired.value.result.type, "success");
    assert.equal(retired.value.projectMutationTracker, undefined);
    assert.equal(retired.value.hostInputMutationTracker, undefined);
    assert.equal(retired.value.candidateMutationTracker, undefined);
    assert.equal(request.status, "rejected");
    assert.equal(request.reason.name, "AbortError");
    assert.equal(project.cache.size, 0);
    assert.equal(project.asked().length, 1);
  } finally {
    finish.resolve();
    project.release();
  }
}
