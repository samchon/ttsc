import assert from "node:assert/strict";
import path from "node:path";
import { pluginSourceState } from "ttsc/plugin-source";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { captureFailedGenerationInputStates } from "../../../../../packages/unplugin/src/core/transform/generation/captureFailedGenerationInputStates";
import { failedGenerationEnvironmentChanged } from "../../../../../packages/unplugin/src/core/transform/generation/failedGenerationEnvironmentChanged";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { preparePluginBuildEnvironments } from "../../../../../packages/unplugin/src/core/transform/inputs/preparePluginBuildEnvironments";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { matchesUniversalHostInputTrees } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputTrees";
import { walkSnapshotComplete } from "../../../../../packages/unplugin/src/core/transform/validation/walkSnapshotComplete";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies that a prepared plugin environment follows its generation's project.
 * A shared source can have different stored build flags in each project.
 *
 * 1. Offer a stale environment to callers that omit the project.
 * 2. Prepare two sources and capture their universal input manifest.
 * 3. Recheck both directly and through a generation transaction.
 * 4. Record a terminal failure and recheck it with the same build flags.
 *
 * @evidence contracts/testing.md#behavioral-verification Real preparation, capture, validation and terminal comparison must recover the environments prepared for this project.
 * @evidence contracts/testing.md#independent-expectations The fixture assigns distinct labels to the project and the unqualified caller. Both sources can share each synchronous qualification.
 * @evidence contracts/testing.md#distinguishing-cases A missing root returns another build environment for the same source. Both precomputed and direct admission must select the matching one.
 * @evidence contracts/testing.md#execution-ownership The unit owns a private plugin tree and supplies a local environment reader through the filesystem boundary. No process starts.
 */
export async function test_plugin_build_environment_uses_generation_project(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-prepared-project-"),
  );
  TestProject.writeFiles(root, {
    "plugin/go.mod": "module example.com/plugin\n",
    "plugin/main.go": "package main\n",
    "sibling/go.mod": "module example.com/sibling\n",
    "sibling/main.go": "package main\n",
    "project/entry.ts": "export {};\n",
  });
  const projectRoot = path.join(root, "project");
  const file = path.join(projectRoot, "entry.ts");
  const directory = path.join(root, "plugin");
  const sibling = path.join(root, "sibling");
  const batches: string[][] = [];
  const { host, readings } = supplyBuildEnvironments("project flags");
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    buildEnvironments: {
      ...readings,
      cachedAll: (directories, scope, project) => {
        const names = [...directories];
        batches.push(names);
        return project === projectRoot
          ? readings.cachedAll(names, scope, project)
          : new Map(names.map((name) => [name, "other flags"]));
      },
    },
  };
  const state = (source: string) =>
    pluginSourceState(source, { environment: "project flags", projectRoot });
  const result = {
    type: "success" as const,
    typescript: {},
    pluginSources: { [directory]: state(directory), [sibling]: state(sibling) },
  } as TtscCachedProjectTransform["result"];
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  await preparePluginBuildEnvironments(
    result,
    filesystem,
    undefined,
    projectRoot,
  );
  const cached = {
    result,
    projectRoot,
    membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
  } as TtscCachedProjectTransform;
  const { validation, failures } = captureUniversalHostInputValidation(
    cached,
    file,
    {},
  );
  assert.ok(validation, "capture lost the prepared project's flags");
  assert.deepEqual(host.prepared, [directory, sibling]);
  assert.equal(validation.treeEnvironments?.get(directory), "project flags");
  assert.ok(matchesUniversalHostInputTrees(cached, validation));
  const proof = TtscGenerationProof.create(cached, file, 1);
  assert.ok(matchesUniversalHostInputTrees(cached, validation, proof));

  const inputStates = captureFailedGenerationInputStates(cached, failures);
  assert.equal(inputStates.get(directory)?.state, state(directory));
  const identities = envelopeDerivation(cached).identityContext;
  const snapshot = collectProjectInputSnapshot(
    projectRoot,
    identities,
    filesystem,
    undefined,
    { policy: cached.membershipPolicy },
  );
  cached.projectDirectories = snapshot.projectDirectories;
  const before = batches.length;
  assert.equal(
    failedGenerationEnvironmentChanged(
      {
        cached,
        declaredInputs: undefined,
        inputStates,
        projectInputHashes: snapshot.hashes,
        projectWalkComplete: walkSnapshotComplete(snapshot, undefined),
        projectWalkFailures: projectWalkFailureFingerprint(
          snapshot,
          undefined,
          projectRoot,
          identities,
        ),
      },
      { currentFile: file, currentSource: "export {};\n", filesystem },
    ),
    false,
  );
  assert.equal(batches.length, before + 1);
  for (const names of batches) assert.deepEqual(names, [directory, sibling]);
}
