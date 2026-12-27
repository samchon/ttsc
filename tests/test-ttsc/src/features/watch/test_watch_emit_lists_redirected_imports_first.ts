import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a new import gets its selected writer before emission (#3537).
 *
 * 1. Let a configured suffix put a new source before a listed file.
 * 2. Keep the import through a body edit and require no second listing.
 * 3. Change to an absolute spelling eligible for a path mapping.
 * 4. Map a builtin to a package with transforms and observe the first writer.
 *
 * @evidence contracts/testing.md#behavioral-verification The resident session reads the project and edited entry. Its workspace plan chooses when to list and which writer runs.
 * @evidence contracts/testing.md#independent-expectations The configured suffix and mappings select files outside the first report. Only the engine host can transform the mapped builtin.
 * @evidence contracts/testing.md#distinguishing-cases A stable import and an unrelated node builtin avoid listings. The absolute spelling shares the relative import's location but only the former can match paths.
 * @evidence contracts/testing.md#execution-ownership This exported unit uses a temporary workspace with in-process compiler and host answers. No writer process starts.
 */
export async function test_watch_emit_lists_redirected_imports_first(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, edit, engine, entry, helper, state, steps } = watch;
  try {
    const native = at("src", "helper.native.ts");
    const absolute = at("src", "helper");
    const mapped = at("src", "mapped.ts");
    fs.writeFileSync(native, "export {};");
    fs.writeFileSync(mapped, "export {};");
    fs.writeFileSync(
      at("tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          moduleSuffixes: [".native", ""],
          outDir: "dist",
          paths: {
            [absolute]: ["./src/mapped.ts"],
            fs: ["./packages/engine/index.ts"],
          },
        },
        files: ["src/index.ts", "src/helper.ts"],
      }),
    );
    state.program = [entry, helper];
    assert.deepEqual(await steps(), ["list", "compile"]);
    assert.deepEqual(await edit('import "node:fs";'), ["compile"]);
    state.program = [entry, helper, native];
    assert.deepEqual(
      await edit('import "./helper";'),
      ["list", "compile"],
      "the writer ran before checking the preferred module suffix",
    );
    assert.deepEqual(await edit('import "./helper"; export const n = 1;'), [
      "compile",
    ]);
    state.program = [entry, helper, mapped];
    assert.deepEqual(await edit(`import ${JSON.stringify(absolute)};`), [
      "list",
      "compile",
    ]);
    state.program = [entry, helper, engine];
    assert.deepEqual(await edit('import "fs";'), [
      "list",
      "load engine",
      "host engine",
    ]);
  } finally {
    await watch.close();
  }
}
