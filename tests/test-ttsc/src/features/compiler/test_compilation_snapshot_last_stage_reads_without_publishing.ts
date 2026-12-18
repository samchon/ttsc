import assert from "node:assert/strict";

import { CompilationSnapshot } from "../../../../../packages/ttsc/src/compiler/internal/CompilationSnapshot";

/**
 * Verifies the last native stage of an invocation is told not to publish the
 * compilation snapshot, and that a stage without a document is left alone.
 *
 * The one-shot transform, the built-in transform host and the runtime emit are
 * each the last stage, yet each wrote the text of every file it read for a
 * stage that never comes (samchon/ttsc#2165).
 *
 * 1. Compose a last stage's environment from one that names a document, and
 *    require the publication switch off, the document and other names kept, and
 *    the input unchanged.
 * 2. Compose it from an environment without a document, and require it returned as
 *    given.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production CompilationSnapshot.lastStage that every last-stage spawn uses, and reads the environment it returns.
 * @evidence contracts/testing.md#independent-expectations The switch value "0" is the driver's documented off value; the document path and the other name are authored here.
 * @evidence contracts/testing.md#distinguishing-cases An environment with a document gets the switch; one without keeps no switch, so a command outside an invocation is unaffected.
 * @evidence contracts/testing.md#execution-ownership Pure in-process composition. It starts no process and changes no global state.
 */
export function test_compilation_snapshot_last_stage_reads_without_publishing(): void {
  const given: NodeJS.ProcessEnv = {
    [CompilationSnapshot.ENV]: "/invocation/inputs.json",
    TTSC_OTHER: "kept",
  };
  const last = CompilationSnapshot.lastStage(given);
  assert.equal(last[CompilationSnapshot.PUBLISH_ENV], "0");
  assert.equal(last[CompilationSnapshot.ENV], "/invocation/inputs.json");
  assert.equal(last.TTSC_OTHER, "kept");
  assert.equal(given[CompilationSnapshot.PUBLISH_ENV], undefined);

  const outside: NodeJS.ProcessEnv = { TTSC_OTHER: "kept" };
  assert.equal(CompilationSnapshot.lastStage(outside), outside);
  assert.equal(outside[CompilationSnapshot.PUBLISH_ENV], undefined);
}
