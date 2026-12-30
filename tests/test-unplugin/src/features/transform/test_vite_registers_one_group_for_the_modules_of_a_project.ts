import assert from "node:assert/strict";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the Vite binding hands every module of one project the same group of
 * inputs and the same matcher.
 *
 * The dev server keeps one registration for each module. A list of its own for
 * each of N modules over N inputs grows with the square of the project.
 *
 * 1. Deliver two modules of one project, each with a dependency of its own.
 * 2. Assert both registrations carry one list and one matcher by reference.
 * 3. Ask the matcher for both modules after a change of the second dependency.
 *
 * @evidence contracts/testing.md#behavioral-verification createViteServeWatchHooks and notifyWatchInputs deliver to a recording observer.
 * @evidence contracts/testing.md#independent-expectations Each module declares exactly one dependency, so a change of one file concerns one module.
 * @evidence contracts/testing.md#distinguishing-cases Two importers of one group, of which the change concerns the second alone. A flat registration fails the unit.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No server, compiler or watcher runs.
 */
export function test_vite_registers_one_group_for_the_modules_of_a_project(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-vite-group-"));
  TestProject.writeFiles(root, {
    "a.ts": "",
    "b.ts": "",
    "a.txt": "",
    "b.txt": "",
    "tsconfig.json": "{}",
  });
  const tsconfig = path.join(root, "tsconfig.json");
  const cached = {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    result: {
      dependencies: { "a.ts": ["a.txt"], "b.ts": ["b.txt"] },
      type: "success" as const,
      typescript: { "a.ts": "", "b.ts": "" },
    },
    scratchDirectory: path.join(root, "disposed"),
    tsconfig,
  };
  type Registration = NonNullable<ViteServeInputWatch["replaceGeneration"]>;
  const registrations: Parameters<Registration>[] = [];
  const observer: Pick<ViteServeInputWatch, "replace" | "replaceGeneration"> = {
    replace: () => assert.fail("Vite accepted the generation"),
    replaceGeneration(...args) {
      registrations.push(args);
      return true;
    },
  };
  const modules = ["a.ts", "b.ts"].map((name) => path.join(root, name));
  for (const file of modules)
    notifyWatchInputs(
      createViteServeWatchHooks("serve", true, observer, file, 12),
      cached,
      file,
      { consulted: [], filesystem: DEFAULT_FILESYSTEM_OPERATIONS, tsconfig },
    );
  assert.deepEqual(
    registrations.map(([file, token, owner, config]) => [
      file,
      token,
      owner,
      config,
    ]),
    modules.map((file) => [file, 12, cached.scratchDirectory, tsconfig]),
  );
  const [first, second] = registrations;
  assert.equal(second![4], first![4], "one list of inputs");
  assert.equal(second![6], first![6], "one matcher");
  for (const registration of registrations)
    assert.ok(
      registration[5].some((entry) => entry.file === tsconfig),
      "each module keeps its config",
    );
  const changed = new Set([path.join(root, "b.txt")]);
  assert.deepEqual(
    registrations.map(([file, , , , , , affected]) => affected(file, changed)),
    [false, true],
  );
}
