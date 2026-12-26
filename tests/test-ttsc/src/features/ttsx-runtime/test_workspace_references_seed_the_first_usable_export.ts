import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { workspaceReferenceDependencies } from "../../../../../packages/ttsc/src/launcher/internal/runtime/workspaceReferenceDependencies";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a cold prebuild uses the target selected for the active
 * conditions, so a JavaScript alternative cannot cause a wasted build (#3372).
 *
 * 1. Compare array fallbacks with blocking condition objects.
 * 2. Distinguish URL filenames from suffixes in queries and fragments.
 * 3. Toggle the native conditions through both startup sources.
 *
 * @evidence contracts/testing.md#behavioral-verification The workspace walker reads an authored reference and the library manifest on each call.
 * @evidence contracts/testing.md#independent-expectations Node's PACKAGE_TARGET_RESOLVE skips blocked and invalid array entries. A valid selection wins before a filesystem lookup, so the fixture needs no target files.
 * @evidence contracts/testing.md#distinguishing-cases Nested arrays and objects, mixed maps, URL escapes, declaration files, JavaScript blockers and opposite switches distinguish the decision from raw suffix or condition scans.
 * @evidence contracts/testing.md#execution-ownership This test-ttsc unit reads temporary files in process with supplied startup arguments. It launches no compiler or worker.
 */
export function test_workspace_references_seed_the_first_usable_export(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({ references: [{ path: "./lib" }] }),
      "lib/tsconfig.json": "{}",
    }),
  );
  const lib = path.join(root, "lib", "tsconfig.json");
  const source = "./src/index.ts";
  const built = "./lib/index.js";
  const seeds = (target: unknown, argv: string[] = [], options?: string) => {
    fs.writeFileSync(
      path.join(root, "lib", "package.json"),
      JSON.stringify({ exports: target, main: source }),
    );
    return workspaceReferenceDependencies(
      path.join(root, "tsconfig.json"),
      argv,
      options,
    );
  };

  assert.deepEqual(
    seeds([null, source]),
    [lib],
    "a null export hid the TypeScript fallback",
  );
  for (const [target, select] of [
    [{ ".": [{ default: null }, source] }, true],
    [["bare.js", "../escape.js", "./%2e%2e/no.js", source], true],
    [[42, [], [{ browser: built }], source], true],
    [[null, built, source], false],
    [{ node: [null, built], default: source }, false],
    [{ node: [null, { browser: built }], default: source }, false],
    [{ node: [], default: source }, false],
    [{ node: [{ browser: built }], default: source }, true],
    [{ node: "bare.ts", default: source }, false],
    [{ import: "bare.ts", require: source }, true],
    [{ ".": null, "./entries/*": "./src/*.ts" }, true],
    [{ ".": "./bad%ZZ", "./ok": source }, true],
    [{ ".": built, default: source }, false],
    [{ "./*/*": source }, false],
    [{ 0: built, default: source }, false],
    ["./node_modules/pkg/index.ts", false],
    ["./src/index%2emts?mode=dev#entry", true],
    ["./src/index.ts#built.js", true],
    ["./lib/index.js?source.ts", false],
    ["./types%2ed.cts", false],
    [null, true],
  ] as const)
    assert.deepEqual(
      seeds(target),
      select ? [lib] : [],
      JSON.stringify(target),
    );

  const addons = { "node-addons": built, default: source };
  const sync = { "module-sync": built, default: source };
  assert.deepEqual(seeds(addons), []);
  assert.deepEqual(seeds(addons, ["--no-addons"]), [lib]);
  assert.deepEqual(seeds(addons, ["--addons"], "--no-addons"), []);
  assert.deepEqual(seeds(addons, ["-C", "node-addons"], "--no-addons"), []);
  assert.deepEqual(seeds(sync), []);
  assert.deepEqual(seeds(sync, [], "--no-experimental-require-module"), [lib]);
  assert.deepEqual(seeds(sync, ["--no-require-module"]), [lib]);
  assert.deepEqual(
    seeds(sync, ["--require-module"], "--no-require-module"),
    [],
  );
}
