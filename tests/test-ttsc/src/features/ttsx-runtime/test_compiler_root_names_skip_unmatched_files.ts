import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";

/**
 * Verifies a runtime build's directory proof keeps selectable names and the
 * derived source root, and ignores a file the compiler would not select.
 *
 * Recording every directory name rebuilt a project when a note was added beside
 * a source (samchon/ttsc#2154).
 *
 * 1. Filter a listing and assert a markdown file drops out while a TypeScript file
 *    stays.
 * 2. Add that markdown file under a project with no rootDir and assert the derived
 *    source root is unchanged.
 * 3. Add a TypeScript file in a new directory and assert the root moves.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter and root walk read a real temporary project.
 * @evidence contracts/testing.md#independent-expectations Selectable extensions and the common directory of the selected files are the expected answers, taken from the config the fixture writes.
 * @evidence contracts/testing.md#distinguishing-cases An unmatched file, a matching file beside it, and a matching file that changes the common directory are separate. Config edits are a different test.
 * @evidence contracts/testing.md#execution-ownership The unit runner owns the temporary directory and removes it. No compiler starts.
 */
export function test_compiler_root_names_skip_unmatched_files(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-root-names-"));
  try {
    const config = path.join(root, "tsconfig.json");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      config,
      JSON.stringify({ compilerOptions: {}, include: ["src"] }),
    );
    fs.writeFileSync(
      path.join(root, "src", "main.ts"),
      "export const value = 1;\n",
    );
    const extensions = CompilerRootNames.extensions(config);
    assert.deepEqual(
      CompilerRootNames.select(["main.ts", "notes.md", "main.js"], extensions),
      ["main.ts"],
    );
    const before = CompilerRootNames.sourceRoot([config]);
    fs.writeFileSync(path.join(root, "src", "notes.md"), "note\n");
    assert.equal(CompilerRootNames.sourceRoot([config]), before);
    fs.mkdirSync(path.join(root, "other"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "other", "extra.ts"),
      "export const extra = 1;\n",
    );
    fs.writeFileSync(
      config,
      JSON.stringify({ compilerOptions: {}, include: ["src", "other"] }),
    );
    assert.notEqual(CompilerRootNames.sourceRoot([config]), before);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
