import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { trackedInputScope } from "../../../../../packages/unplugin/src/core/transform/tracker/trackedInputScope";
import { trackedInputScopes } from "../../../../../packages/unplugin/src/core/transform/tracker/trackedInputScopes";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch covers of an input exactly what the compiler asked about it.
 *
 * A narrower scope leaves a change unheard, and the old output is served. A
 * wider one sends every delivery to the disk again.
 *
 * 1. Ask for the scope of a file, a directory and an absent path, each with one
 *    recorded question of the compiler.
 * 2. Ask without a record, where the kind of the entry decides.
 * 3. Ask for a directory that holds the source of a plugin.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scope functions answer for real entries of a temporary project.
 * @evidence contracts/testing.md#independent-expectations The question decides. A listing changes with its children, a failed read with the content, and an existence question with the entry alone. Nobody knows what can appear below an absent path, so its whole subtree counts.
 * @evidence contracts/testing.md#distinguishing-cases One directory gets four scopes from four questions, and one empty record gets three from three kinds of entry.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that opens no watch.
 */
export function test_tracked_input_scope_is_as_wide_as_the_observation(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject({ "src/main.ts": "export {};\n" }),
  );
  const file = path.join(root, "src", "main.ts");
  const directory = path.join(root, "src");
  const absent = path.join(root, "absent.ts");
  for (const [name, input, observation, expected] of [
    ["a read file", file, { readFile: { ok: true, hash: "" } }, "content"],
    ["a failed read", absent, { readFile: { ok: false } }, "content"],
    ["listed links", directory, { directoryLinks: [] }, "children"],
    [
      "a listing",
      directory,
      { accessibleEntries: { directories: [], files: ["main.ts"] } },
      "children",
    ],
    ["an existing file", file, { fileExists: true }, "presence"],
    ["no directory", absent, { directoryExists: false }, "presence"],
    ["a kind", directory, { stat: "directory" }, "presence"],
    ["a target", directory, { realpath: { ok: false } }, "presence"],
    ["an empty record of a file", file, {}, "content"],
    ["an empty record of a directory", directory, {}, "subtree"],
    ["an empty record of nothing", absent, {}, "subtree"],
    ["no record of a file", file, undefined, "content"],
    ["no record of nothing", absent, undefined, "subtree"],
  ] as [
    string,
    string,
    ITtscCompilerTransformation.IInputObservation | undefined,
    string,
  ][])
    ledger.row(name, () =>
      assert.equal(
        trackedInputScope(input, observation, DEFAULT_FILESYSTEM_OPERATIONS),
        expected,
      ),
    );
  ledger.row("a plugin source", () =>
    assert.deepEqual(
      [
        ...trackedInputScopes({
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          inputs: [directory, file],
          projectRoot: root,
          result: {
            type: "success",
            diagnostics: [],
            pluginSources: { [directory]: "digest" },
            typescript: {},
          },
        }),
      ],
      [
        [directory, "tree"],
        [file, "content"],
      ],
    ),
  );
  ledger.throwIfFailed("a scope did not match the question");
}
