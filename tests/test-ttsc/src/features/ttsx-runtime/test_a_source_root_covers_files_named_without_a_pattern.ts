import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the derived source root covers a file that `include` names without a
 * pattern, because the compiler lays its output out below the same root.
 *
 * No listing shows such a file: the name may also stand for a directory, so the
 * walk asks for it by itself. A pattern below that name selects nothing.
 *
 * 1. Name an existing source and one that does not exist, each also as the base of
 *    a pattern, and require the directory of the existing one.
 * 2. Write the second source, and require the common directory of both.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader resolves the config, and the production walk derives the root from its real files.
 * @evidence contracts/testing.md#independent-expectations The root is the directory that holds the files written so far.
 * @evidence contracts/testing.md#distinguishing-cases The same config before and after the second file exists; each name stands before or behind the pattern that begins with it.
 * @evidence contracts/testing.md#execution-ownership In-process over one temporary project. No compiler starts.
 */
export function test_a_source_root_covers_files_named_without_a_pattern(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "sources/main.ts": "export {};",
      "app/tsconfig.json": JSON.stringify({
        include: [
          "../sources/main.ts",
          "../sources/main.ts/**/*.ts",
          "../other/new.ts/**/*.ts",
          "../other/new.ts",
        ],
      }),
    }),
  );
  const project = readProjectConfig({
    tsconfig: path.join(root, "app", "tsconfig.json"),
  });
  const derive = () =>
    CompilerRootNames.sourceRoot(
      project.configPaths,
      (file) => project.configFiles!.get(file)!,
      project.rootSelection,
    );
  assert.equal(derive(), path.join(root, "sources"));
  fs.mkdirSync(path.join(root, "other"));
  fs.writeFileSync(path.join(root, "other", "new.ts"), "export {};");
  assert.equal(derive(), root);
}
