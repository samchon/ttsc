import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a newly external module lists its helper before writing (#3541).
 *
 * 1. Edit a global script under legacy module detection.
 * 2. Export its value, making the mapped tslib a workspace source.
 * 3. Edit the value without changing the import.
 *
 * @evidence contracts/testing.md#behavioral-verification The resident watch reads an edited project and chooses the writer using authored list and host responses.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's loader adds helpers on the export. The paths mapping selects a package only the transform host can write.
 * @evidence contracts/testing.md#distinguishing-cases The global edit needs no lookup. The first external edit must list before emission. The next edit retains its writer.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. Its temporary workspace uses in-process compiler and plugin answers.
 */
export async function test_watch_emit_lists_implicit_helpers_first(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, edit, engine, entry, state, steps } = watch;
  try {
    fs.writeFileSync(
      at("tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          importHelpers: true,
          moduleDetection: "legacy",
          outDir: "dist",
          paths: { tslib: ["./packages/engine/index.ts"] },
        },
        files: ["src/index.ts"],
      }),
    );
    fs.writeFileSync(entry, "const n = 0;");
    assert.deepEqual(await steps(), ["list", "compile"]);
    assert.deepEqual(await edit("const n = 1;"), ["compile"]);
    state.program = [entry, engine];
    assert.deepEqual(
      await edit("export const n = 1;"),
      ["list", "load engine", "host engine"],
      "the writer ran before checking the implicit helper",
    );
    assert.deepEqual(await edit("export const n = 2;"), ["host engine"]);
  } finally {
    await watch.close();
  }
}
