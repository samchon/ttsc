import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveRuntimeCleanTargets } from "../../../../../packages/ttsc/src/launcher/internal/runtime/resolveRuntimeCleanTargets";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the cleanup planner selects absent or empty trees and preserves
 * legacy and malformed-owner runs without selecting deletion targets.
 *
 * Ownership uncertainty is not evidence that cleanup can remove a run.
 *
 * 1. Plan cleanup for a cache with no runtime tree and with an empty one and
 *    require the runtime directory as the only target.
 * 2. Add a legacy run directory and require it kept with no target.
 * 3. Add a run whose owner record is unparseable and require both runs kept with
 *    no target.
 * 4. Add retired runs beside the index and require them as the only target.
 * 5. Plan for a root the file system refuses and require its error.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual resolveRuntimeCleanTargets selects an absent or empty runtime tree for removal, then preserves both a legacy unowned run and a malformed owner record with no deletion targets.
 * @evidence contracts/testing.md#independent-expectations Cleanup may remove a runtime tree with no runs, but cannot infer process death from a missing or unparsable owner record; literal independently authored run paths define the expected protected set. Node itself refuses a path with a null byte.
 * @evidence contracts/testing.md#distinguishing-cases Missing index and empty index select the whole tree; a legacy and a malformed owner protect their runs, but not the trash beside them; a native invalid-path error remains an error. test_runtime_owner_index_preserves_claims_and_conservative_cleanup owns live and remote owners, and test_runtime_cleanup_pins_a_retargeted_run_index an ended one.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/ttsx-runtime calls the actual planner over real temporary directories and starts no process.
 */
export function test_runtime_cleanup_preserves_unproven_owners_and_selects_an_absent_tree(): void {
  const cache = TestProject.tmpdir("runtime-clean-plan-");
  const runtime = path.join(cache, "ttsx");
  const runs = path.join(runtime, "project");
  assert.deepEqual(resolveRuntimeCleanTargets(cache), {
    kept: [],
    targets: [runtime],
  });
  fs.mkdirSync(runs, { recursive: true });
  assert.deepEqual(resolveRuntimeCleanTargets(cache), {
    kept: [],
    targets: [runtime],
  });
  const legacy = path.join(fs.realpathSync.native(runs), "legacy");
  fs.mkdirSync(legacy);
  assert.deepEqual(resolveRuntimeCleanTargets(cache), {
    kept: [legacy],
    targets: [],
  });
  const unknown = path.join(fs.realpathSync.native(runs), "unknown");
  fs.mkdirSync(unknown);
  fs.writeFileSync(path.join(unknown, "owner-12.json"), "{", "utf8");
  const plan = resolveRuntimeCleanTargets(cache);
  assert.deepEqual([...plan.kept].sort(), [legacy, unknown].sort());
  assert.deepEqual(plan.targets, []);

  // A retired run belongs to no process, whatever the index still holds.
  const trash = path.join(runtime, ".trash");
  fs.mkdirSync(path.join(trash, "retired"), { recursive: true });
  const emptied = resolveRuntimeCleanTargets(cache);
  assert.deepEqual([...emptied.kept].sort(), [legacy, unknown].sort());
  assert.deepEqual(emptied.targets, [trash]);

  // A root the file system refuses is an error, not an empty tree.
  assert.throws(() => resolveRuntimeCleanTargets(path.join(cache, "\0")), {
    code: "ERR_INVALID_ARG_VALUE",
  });
}
