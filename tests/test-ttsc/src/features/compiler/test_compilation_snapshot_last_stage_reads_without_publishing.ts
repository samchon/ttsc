import assert from "node:assert/strict";

import { CompilationSnapshot } from "../../../../../packages/ttsc/src/compiler/internal/CompilationSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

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
 * 3. Open an invocation from an environment whose outer invocation switched
 *    publication off, and require its stages to see a document and no switch.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production CompilationSnapshot.lastStage that every last-stage spawn uses, and reads the environment it returns.
 * @evidence contracts/testing.md#independent-expectations The switch value "0" is the driver's documented off value; the document path and the other name are authored here.
 * @evidence contracts/testing.md#distinguishing-cases An environment with a document gets the switch; one without keeps no switch, so a command outside an invocation is unaffected; a nested invocation drops the outer switch.
 * @evidence contracts/testing.md#execution-ownership In-process composition; the opened invocation's document directory is removed by CompilationSnapshot.run itself. It starts no process and changes no global state.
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

  const nested = CompilationSnapshot.run(
    {
      [CompilationSnapshot.ENV]: "/outer/inputs.json",
      [CompilationSnapshot.PUBLISH_ENV]: "0",
    },
    // The document goes to a temporary folder outside the project.
    TestProject.tmpdir("ttsc-snapshot-project-"),
    [],
    (env) => ({
      document: env[CompilationSnapshot.ENV],
      publish: env[CompilationSnapshot.PUBLISH_ENV],
    }),
  );
  assert.notEqual(nested.document, "/outer/inputs.json");
  assert.equal(nested.publish, undefined, "the outer switch does not leak");
}
