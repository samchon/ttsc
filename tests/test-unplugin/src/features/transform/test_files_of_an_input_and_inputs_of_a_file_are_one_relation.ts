import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { deriveWatchInputsFromIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/deriveWatchInputsFromIndexes";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { selectAffectedFiles } from "../../../../../packages/unplugin/src/core/transform/envelope/selectAffectedFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the files of a changed input are those that have it as an input.
 *
 * One selection walks from a file to its inputs, another one from an input back
 * to the files. A class of inputs that only one of them knows leaves a module
 * stale after an edit, or runs it for nothing.
 *
 * 1. Author one answer with an input of every class, a cycle of imports, a module
 *    that declares its inputs complete, one that is volatile as well, and one
 *    that imports nothing.
 * 2. For each input, write out the modules that depend on it, and assert that both
 *    selections give them.
 * 3. Change each pair of inputs at once, and assert the modules of either.
 *
 * @evidence contracts/testing.md#behavioral-verification Both selections run whole over the same indexes of one authored answer.
 * @evidence contracts/testing.md#independent-expectations The table follows from the authored imports and declarations: a complete module gives up its imports and the globals, and nothing gives up a config or a failed lookup.
 * @evidence contracts/testing.md#distinguishing-cases Each class of inputs has a module that depends on it and, where the class allows it, one that does not. A module is itself an input, and two paths of the compile are no input at all.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder. No compiler starts.
 */
export function test_files_of_an_input_and_inputs_of_a_file_are_one_relation(): void {
  const modules = [
    "entry.ts",
    "middle.ts",
    "leaf.ts",
    "complete.ts",
    "volatile.ts",
    "lone.ts",
  ];
  const all = modules;
  const table: Record<string, string[]> = {
    // The imports entry -> middle -> leaf -> entry are a cycle.
    "entry.ts": ["middle.ts", "leaf.ts", "volatile.ts"],
    "middle.ts": ["entry.ts", "leaf.ts", "complete.ts", "volatile.ts"],
    "leaf.ts": ["entry.ts", "middle.ts", "volatile.ts"],
    "complete.ts": [],
    "volatile.ts": [],
    "lone.ts": [],
    "global.d.ts": [
      "entry.ts",
      "middle.ts",
      "leaf.ts",
      "volatile.ts",
      "lone.ts",
    ],
    "tsconfig.json": all,
    "types.json": all,
    "leaf-probe.ts": [
      "entry.ts",
      "middle.ts",
      "leaf.ts",
      "complete.ts",
      "volatile.ts",
    ],
    "lone-probe.ts": ["lone.ts"],
    "asset.txt": ["complete.ts", "lone.ts"],
    "lint.config.ts": all,
    plugin: all,
    // What the adapter itself wrote for the compile.
    "generated.json": [],
    "scratch/tsconfig.json": [],
    "unrelated.ts": [],
  };
  const root = TestProject.physicalPath(
    TestProject.createProject(
      Object.fromEntries(modules.map((name) => [name, ""])),
    ),
  );
  const at = (name: string): string => path.join(root, name);
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: Object.fromEntries(modules.map((name) => [name, ""])),
    dependencies: {
      "complete.ts": ["asset.txt", "middle.ts"],
      "lone.ts": ["asset.txt"],
    },
    dependenciesComplete: ["complete.ts", "volatile.ts"],
    hostInputs: ["lint.config.ts"],
    volatile: ["volatile.ts"],
    graph: {
      candidates: {
        "leaf.ts": ["leaf-probe.ts"],
        "lone.ts": ["lone-probe.ts"],
      },
      configs: ["tsconfig.json", "generated.json", "scratch/tsconfig.json"],
      edges: {
        "entry.ts": ["middle.ts"],
        "middle.ts": ["leaf.ts"],
        "leaf.ts": ["entry.ts"],
        "complete.ts": ["leaf.ts"],
        "volatile.ts": ["leaf.ts"],
      },
      globals: ["global.d.ts"],
      resolutionInputs: ["types.json"],
    },
  };
  const state = envelopeDerivation({ projectRoot: root, result });
  const graph = envelopeGraphIndexes(state, { projectRoot: root, result });
  const options = {
    projectRoot: root,
    scratchDirectory: at("scratch"),
    temporaryTsconfig: at("generated.json"),
  };
  const plugins = [at("plugin")];
  const inputs = new Map(
    modules.map((name) => [
      name,
      new Set(
        deriveWatchInputsFromIndexes(
          state,
          graph,
          { ...options, file: at(name) },
          result,
          plugins,
          derivationIdentity(state, at(name)),
        ),
      ),
    ]),
  );
  const affected = (changed: readonly string[]): string[] => {
    const reaches = selectAffectedFiles(
      state,
      graph,
      options,
      result,
      plugins,
      new Set(changed.map(at)),
    );
    return modules.filter((name) => reaches(at(name)));
  };

  const ledger = new TestFailureLedger();
  const names = Object.keys(table);
  for (const name of names)
    ledger.row(name, () => {
      assert.deepEqual(
        modules.filter((module) => inputs.get(module)!.has(at(name))),
        table[name],
        "the modules that have it as an input",
      );
      assert.deepEqual(
        affected([name]),
        table[name],
        "the modules that its change reaches",
      );
      for (const other of names)
        assert.deepEqual(
          affected([name, other]),
          modules.filter(
            (module) =>
              table[name]!.includes(module) || table[other]!.includes(module),
          ),
          `together with ${other}`,
        );
    });
  ledger.throwIfFailed("inputs and files disagree");
}
