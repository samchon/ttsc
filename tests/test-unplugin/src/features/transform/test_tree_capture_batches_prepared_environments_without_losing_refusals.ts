import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pluginSourceState } from "ttsc/plugin-source";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { preparePluginBuildEnvironments } from "../../../../../packages/unplugin/src/core/transform/inputs/preparePluginBuildEnvironments";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies prepared plugin trees retain their individual authority while
 * sharing current environment observations during synchronous capture.
 *
 * Several plugin directories commonly use one SDK. Sharing native queries must
 * still refuse a changed or missing source.
 *
 * 1. Prepare two physical roots and check each environment.
 * 2. Replace one root with a link to the same bytes. Require refusal without
 *    another environment request, then restore the directory.
 * 3. Edit one source and require a refresh for that tree alone.
 * 4. Remove the source and restore its original bytes to check recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises actual preparePluginBuildEnvironments and captureUniversalHostInputValidation over two native source trees. It asserts complete manifest coverage and each prepared environment, then no admitted manifest and the changed directory's classified failure after authored edits and removal.
 * @evidence contracts/testing.md#independent-expectations The fixture supplies the environment labels, edits and exact preparation order. A toolchain refresh cannot restore a moved directory.
 * @evidence contracts/testing.md#distinguishing-cases A link preserves all source bytes but changes the selected root. A content edit preserves the root. Each has a stable sibling and a recovery step.
 * @evidence contracts/testing.md#execution-ownership This discoverable unit calls authored source directly and supplies the build environments. No process runs. No globals or foreign methods are replaced; finally removes its isolated native root.
 */
export async function test_tree_capture_batches_prepared_environments_without_losing_refusals(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-batched-tree-capture-"),
  );
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  for (const name of ["first", "second"])
    TestProject.writeFiles(root, {
      [`${name}/go.mod`]: "module example.com/plugin\n",
      [`${name}/main.go`]: "package main\n",
    });
  const secondMain = path.join(second, "main.go");
  const original = fs.readFileSync(secondMain);
  try {
    const { host, readings } = supplyBuildEnvironments("unused");
    host.directories.set(first, "first environment");
    host.directories.set(second, "second environment");
    const filesystem = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      buildEnvironments: readings,
    };
    const result = {
      type: "success" as const,
      typescript: {},
      pluginSources: {
        [first]: pluginSourceState(first, {
          environment: "first environment",
          projectRoot: root,
        }),
        [second]: pluginSourceState(second, {
          environment: "second environment",
          projectRoot: root,
        }),
      },
    } as TtscCachedProjectTransform["result"];
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    await preparePluginBuildEnvironments(result, filesystem, undefined, root);
    assert.deepEqual(host.prepared, [first, second]);
    const cached = { projectRoot: root, result } as TtscCachedProjectTransform;
    const capture = () =>
      captureUniversalHostInputValidation(
        cached,
        path.join(root, "entry.ts"),
        {},
      );
    const accepted = capture();
    assert.equal(accepted.failures.entries.length, 0);
    assert.deepEqual([...accepted.validation!.trees.keys()], [first, second]);
    assert.equal(
      accepted.validation!.treeEnvironments!.get(first),
      "first environment",
    );
    assert.equal(
      accepted.validation!.treeEnvironments!.get(second),
      "second environment",
    );

    const moved = path.join(root, "moved");
    fs.renameSync(second, moved);
    fs.symlinkSync(moved, second, "junction");
    await preparePluginBuildEnvironments(result, filesystem, undefined, root);
    assert.equal(capture().validation, undefined, "accepted a redirected root");
    assert.deepEqual(
      host.prepared,
      [first, second],
      "refreshed the environment of a redirected root",
    );
    fs.unlinkSync(second);
    fs.renameSync(moved, second);
    assert.ok(capture().validation, "restored root must recover");

    fs.appendFileSync(secondMain, "// actual source edit\n");
    await preparePluginBuildEnvironments(result, filesystem, undefined, root);
    assert.deepEqual(host.prepared, [first, second, second]);
    const edited = capture();
    assert.equal(edited.validation, undefined);
    assert.ok(
      edited.failures.entries.some(
        (failure) =>
          failure.path === second && failure.kind === "content-changed",
      ),
    );
    fs.rmSync(secondMain);
    assert.equal(capture().validation, undefined);
    fs.writeFileSync(secondMain, original);
    assert.ok(
      capture().validation,
      "actual restoration must recover authority",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
