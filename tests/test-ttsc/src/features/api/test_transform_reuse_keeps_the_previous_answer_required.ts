import assert from "node:assert/strict";
import type { ITtscCompilerTransformReuse } from "ttsc";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a first lease needs no certificate while a reuse record always
 * names a previous answer for strict consumers (samchon/ttsc#3509).
 *
 * 1. Start with a lease that rejects a read of the change certificate.
 * 2. Read the previous answer through the record and the method parameter.
 * 3. Inspect both requests received by the supplied compiler operation.
 *
 * @evidence contracts/testing.md#behavioral-verification The source compiler prepares both requests. The strict test project checks the package type.
 * @evidence contracts/testing.md#independent-expectations The v0.41.2 type permits an unconditional read. Only the second call has a generation to update.
 * @evidence contracts/testing.md#distinguishing-cases The same lease crosses both calls. A first call that consults the certificate fails before reaching the operation.
 * @evidence contracts/testing.md#execution-ownership This discovered unit supplies the asynchronous operation in process without running a worker.
 */
export async function test_transform_reuse_keeps_the_previous_answer_required(): Promise<void> {
  const requests: unknown[] = [];
  const compiler = new TtscCompiler(
    { cwd: TestProject.tmpdir("ttsc-reuse-") },
    {
      transformAsync: async (_context, request) => {
        requests.push(request);
        return {
          generation: "first",
          result: { diagnostics: [], status: 0, stderr: "", stdout: "" },
          typescript: { "a.ts": "source" },
        };
      },
    },
  );
  const lease = {};
  const previous = await compiler.transformAsync({
    lease,
    get changed(): never {
      return assert.fail("No certificate exists on the first request");
    },
  });
  assert.equal(previous.type, "success", "initial lease read a certificate");
  const kind = (reuse: ITtscCompilerTransformReuse) => reuse.previous.type;
  type Published = import("ttsc").TtscCompiler;
  type Argument = NonNullable<Parameters<Published["transformAsync"]>[0]>;
  const previousKind = (request: Argument) => request.previous.type;
  const reuse: ITtscCompilerTransformReuse = {
    changed: ["a.ts"],
    complete: true,
    lease,
    previous,
  };
  assert.equal(kind(reuse), "success");
  assert.equal(previousKind(reuse), "success");
  assert.equal((await compiler.transformAsync(reuse)).type, "success");
  assert.deepEqual(requests, [
    { lease },
    { changed: ["a.ts"], complete: true, generation: "first", lease },
  ]);
}
