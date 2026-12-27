import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the v0.41.2 watch callback because the host calls its fourth
 * argument to invalidate just the delivered module (samchon/ttsc#3508).
 *
 * 1. Deliver two modules with independent dependencies to the same host.
 * 2. Reuse one change set and check each module after replacing its contents.
 * 3. Refuse a group and deliver through a linked root for flat registration.
 * 4. Deliver both to Vite and check its shared project and matcher.
 *
 * @evidence contracts/testing.md#behavioral-verification notifyWatchInputs calls the host and the Vite binding with real routing observations.
 * @evidence contracts/testing.md#independent-expectations The released signature fixes the positions. Each source declares exactly one distinct input.
 * @evidence contracts/testing.md#distinguishing-cases Both modules see the same set change twice. Refusal and a linked root retain flat registration. Vite receives a single predicate for both importers.
 * @evidence contracts/testing.md#execution-ownership One discovered unit exercises source callbacks on a temporary project without a compiler or server.
 */
export function test_watch_inputs_bind_the_released_generation_callback_to_its_module(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-"));
  const root = path.join(parent, "project");
  TestProject.writeFiles(root, {
    "a.ts": "",
    "b.ts": "",
    "a.txt": "",
    "b.txt": "",
    "tsconfig.json": "{}",
  });
  const project = (projectRoot: string) => {
    const tsconfig = path.join(projectRoot, "tsconfig.json");
    return {
      inputHashes: {},
      membershipPolicy: readProjectMembershipPolicy(tsconfig),
      projectRoot,
      result: {
        dependencies: { "a.ts": ["a.txt"], "b.ts": ["b.txt"] },
        type: "success" as const,
        typescript: { "a.ts": "", "b.ts": "" },
      },
      scratchDirectory: path.join(projectRoot, "disposed"),
      tsconfig,
    };
  };
  const direct = project(root);
  const deliver = (hooks: TtscTransformHooks, name: string, cached = direct) =>
    notifyWatchInputs(hooks, cached, path.join(cached.projectRoot, name), {
      consulted: [],
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      tsconfig: cached.tsconfig,
    });
  const a = path.join(root, "a.txt");
  const b = path.join(root, "b.txt");
  const matches: ((changed: ReadonlySet<string>) => boolean)[] = [];
  const flat: string[][] = [];
  let accept = true;
  const hooks: TtscTransformHooks = {
    addWatchFiles: (inputs) =>
      flat.push(inputs.map((item) => item.file).sort()),
    watchGeneration(owner, inputs, local, affected) {
      assert.equal(
        arguments.length,
        4,
        "watchGeneration receives four arguments",
      );
      assert.equal(owner, direct.scratchDirectory);
      assert.deepEqual(inputs.map((input) => input.file).sort(), [a, b]);
      assert.deepEqual(
        local.map((input) => input.file),
        [direct.tsconfig],
      );
      matches.push(affected);
      return accept;
    },
  };
  deliver(hooks, "a.ts");
  deliver(hooks, "b.ts");
  assert.deepEqual(flat, []);
  const changed = new Set([a]);
  const answers = () => matches.map((match) => match(changed));
  assert.deepEqual(answers(), [true, false]);
  changed.clear();
  changed.add(b);
  assert.deepEqual(answers(), [false, true]);
  changed.clear();
  assert.deepEqual(answers(), [false, false]);

  accept = false;
  deliver(hooks, "a.ts");
  const link = path.join(parent, "alias");
  fs.symlinkSync(root, link, process.platform === "win32" ? "junction" : "dir");
  deliver(hooks, "a.ts", project(link));
  assert.equal(matches.length, 3);
  assert.deepEqual(flat, [
    [a, direct.tsconfig],
    [path.join(link, "a.txt"), path.join(link, "tsconfig.json")],
  ]);

  type Registration = NonNullable<ViteServeInputWatch["replaceGeneration"]>;
  const registrations: Parameters<Registration>[] = [];
  const observer: Pick<ViteServeInputWatch, "replace" | "replaceGeneration"> = {
    replace: () => assert.fail("Vite accepted the generation"),
    replaceGeneration(...args) {
      registrations.push(args);
      return true;
    },
  };
  for (const name of ["a.ts", "b.ts"]) {
    const file = path.join(root, name);
    const serve = createViteServeWatchHooks("serve", true, observer, file, 12);
    deliver(serve!, name);
  }
  assert.equal(registrations.length, 2);
  const paths = new Set([b]);
  for (const [index, registration] of registrations.entries()) {
    const [file, token, owner, config, inputs, local, affected] = registration;
    assert.equal(file, path.join(root, index === 0 ? "a.ts" : "b.ts"));
    assert.equal(token, 12);
    assert.equal(owner, direct.scratchDirectory);
    assert.equal(config, direct.tsconfig);
    assert.equal(inputs, registrations[0]![4]);
    assert.ok(local.some((entry) => entry.file === direct.tsconfig));
    assert.equal(affected, registrations[0]![6]);
    assert.equal(affected(file, paths), index === 1);
  }
}
