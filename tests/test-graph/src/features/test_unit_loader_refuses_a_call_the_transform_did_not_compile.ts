import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createServer } from "../../../../packages/graph/src/server/createServer";
import { TestProject } from "../../../utils/src/TestProject";
import type { createUnitRefusals } from "../../../utils/src/internal/createUnitRefusals";

/**
 * Verifies a unit case that reaches a typia call is refused by name.
 *
 * The unit loader compiles single files and applies no transform. The graph
 * server reported typia's own error and exited, and a case that played its
 * client over supplied streams waited until the runner ended the worker.
 *
 * 1. Load the graph's server source, a CommonJS module that calls typia, and
 *    require that loading alone is no refusal.
 * 2. Call it, and call typia from an ES module, and require both refusals.
 * 3. Import ttsc from a module outside the checkout, which installed none, and
 *    require that the loader does not lend it the checkout's own.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader and guard of this very worker serve the product source and an authored module, and the case reads what the guard recorded.
 * @evidence contracts/testing.md#independent-expectations createServer.ts calls typia.llm.controller, and the module here calls typia.is; a refusal must name exactly those.
 * @evidence contracts/testing.md#distinguishing-cases A loaded source contrasts with a called one, and CommonJS with an ES module, which reach the stand-in in two ways. The module outside the checkout contrasts with every authored source that imports ttsc.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Ending a refused case that waits belongs to test_unit_worker_isolates_and_reports_each_file.
 */
export async function test_unit_loader_refuses_a_call_the_transform_did_not_compile(): Promise<void> {
  const { enterCase } = createRequire(import.meta.url)(
    "../../../utils/src/internal/installUnitProcessGuard.cjs",
  ) as { enterCase: ReturnType<typeof createUnitRefusals>["enter"] };
  const file = path.join(TestProject.tmpdir("ttsc-unit-typia-"), "calls.mts");
  fs.writeFileSync(
    file,
    'import typia from "typia";\nexport const call = () => typia.is<string>("");\n',
  );
  const { call } = (await import(pathToFileURL(file).href)) as {
    call: () => unknown;
  };

  // A record of its own keeps the runner from counting these against the case.
  const refusals = enterCase("test_refused");
  assert.deepEqual(refusals(), []);
  assert.throws(
    () => createServer(() => assert.fail("no graph is asked"), "1.0.0"),
    /^Error: A unit case must not call typia\.llm\.controller, .*: test_refused$/u,
  );
  assert.throws(call, /must not call typia\.is, /u);
  assert.deepEqual(
    refusals().map((deed) => deed.split(",")[0]),
    ["call typia.llm.controller", "call typia.is"],
  );

  // 3.
  const foreign = path.join(path.dirname(file), "foreign.mts");
  fs.writeFileSync(foreign, 'import "ttsc/tsconfig";\n');
  await assert.rejects(import(pathToFileURL(foreign).href), {
    code: "ERR_MODULE_NOT_FOUND",
  });
}
