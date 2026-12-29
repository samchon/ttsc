import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { compilerSnapshotFailureClassifier } from "../../../../../packages/unplugin/src/core/transform/generation/compilerSnapshotFailureClassifier";
import { selectPersistentHostInputs } from "../../../../../packages/unplugin/src/core/transform/generation/selectPersistentHostInputs";
import { selectReportedMembershipPolicy } from "../../../../../packages/unplugin/src/core/transform/generation/selectReportedMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a generation keeps the facts of its project and leaves out the files
 * and spellings that only the adapter or the compiler made.
 *
 * A scratch file is gone after the compile, so a generation that kept it would
 * never match again. A folder reported under its second name is the same
 * folder, and to count it as news would compile the project twice.
 *
 * 1. Select host inputs that contain the generated config and a scratch file.
 * 2. Report an output directory at the root itself, under its physical name, and
 *    then one elsewhere.
 * 3. Classify a failure of a compiler snapshot that names no path.
 *
 * @evidence contracts/testing.md#behavioral-verification The three selections answer for authored results.
 * @evidence contracts/testing.md#independent-expectations The unit names the scratch files and both spellings of the root itself.
 * @evidence contracts/testing.md#distinguishing-cases A kept input stands beside two temporary ones, the known root beside another folder, and a named failure beside an unnamed one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal results and one temporary directory. No compiler runs.
 */
export function test_generation_selects_only_the_facts_of_its_project(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": "{}",
      "scratch/tsconfig.json": "{}",
      "generated/tsconfig.json": "{}",
    }),
  );
  const kept = path.join(root, "tsconfig.json");
  const temporaryTsconfig = path.join(root, "generated", "tsconfig.json");
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
    hostInputs: [
      "tsconfig.json",
      "scratch/tsconfig.json",
      "generated/tsconfig.json",
    ],
  };
  assert.deepEqual(
    selectPersistentHostInputs({
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      projectRoot: root,
      result,
      scratchDirectory: path.join(root, "scratch"),
      temporaryTsconfig,
    }),
    [kept],
  );

  const spelled = path.resolve("linked", "project");
  const physical = path.resolve("physical", "project");
  const learned = (outDir: string): boolean =>
    selectReportedMembershipPolicy(
      {
        excludedDirectories: [spelled],
        inputExtensions: [".ts"],
        rootFileSpecs: {
          files: [],
          include: ["**/*"],
          root: { path: spelled, realpath: physical },
        },
        sources: [],
        useCaseSensitiveFileNames: true,
      },
      {
        type: "success",
        typescript: {},
        graph: {
          edges: {},
          globals: [],
          configs: [],
          membership: {
            inputExtensions: [".ts"],
            outDir,
            declarationDir: null,
          },
        },
      },
    ).membershipPolicyLearned;
  assert.equal(learned(physical), false, "one folder under two names");
  assert.equal(learned(path.join(physical, "lib")), true);
  assert.equal(learned(path.resolve("elsewhere")), true);

  const main = path.join(root, "main.ts");
  const classify = compilerSnapshotFailureClassifier(
    {
      type: "success",
      typescript: {},
      graph: {
        edges: {},
        globals: [],
        configs: [],
        compilationSnapshot: "snapshot",
        inputObservations: { "main.ts": { fileExists: true } },
      },
    },
    root,
  )!;
  const failure = { domain: "graph", kind: "content-changed" } as const;
  assert.equal(classify({ ...failure, path: main }), true);
  assert.equal(classify(failure), false, "nothing says which input it was");
  assert.equal(classify({ ...failure, path: kept }), false);
}
