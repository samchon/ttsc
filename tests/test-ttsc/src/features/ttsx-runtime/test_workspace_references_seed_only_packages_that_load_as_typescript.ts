import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { workspaceReferenceDependencies } from "../../../../../packages/ttsc/src/launcher/internal/runtime/workspaceReferenceDependencies";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which referenced projects a first run builds beside its entry: those
 * whose package Node loads as TypeScript under the active conditions.
 *
 * A project left out is compiled at its first import, one after another. One
 * taken in by mistake costs a compile nothing asks for (samchon/ttsc#2122).
 *
 * 1. Decide each shape of a manifest with the condition and without it.
 * 2. Read the condition from each spelling Node accepts.
 * 3. Walk references that repeat, turn in a circle, lead nowhere or into an
 *    installed package.
 *
 * @evidence contracts/testing.md#behavioral-verification The production discovery reads real configs and manifests.
 * @evidence contracts/testing.md#independent-expectations Each answer follows from Node's rule for package exports: the first matching key decides, and null refuses.
 * @evidence contracts/testing.md#distinguishing-cases Strings, conditions, nested conditions, subpaths, arrays, refusals, declarations, main fields and broken manifests are rows, each under two sets of conditions.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory.
 */
export function test_workspace_references_seed_only_packages_that_load_as_typescript(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-seeds-"));
  const write = (name: string, value: unknown): string => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
    return file;
  };
  const entry = write("app/tsconfig.json", {
    references: [{ path: "../lib" }],
  });
  const lib = write("lib/tsconfig.json", {});
  const seeds = (
    execArgv: string[],
    nodeOptions?: string,
    from = entry,
  ): string[] => workspaceReferenceDependencies(from, execArgv, nodeOptions);

  // 1. Whether each manifest loads TypeScript, with "source" and without it.
  const source = "./src/index.ts";
  const built = "./lib/index.js";
  for (const [manifest, active, plain] of [
    [{ exports: source }, true, true],
    [{ exports: built, main: source }, false, false],
    [{ exports: { source, default: built } }, true, false],
    // The first key that matches decides, wherever the condition stands.
    [{ exports: { default: built, source } }, false, false],
    [{ exports: { import: source, default: built } }, true, true],
    [{ exports: { require: source, default: built } }, true, true],
    [{ exports: { browser: source, default: built } }, false, false],
    [{ exports: { node: { source }, default: built } }, true, false],
    [{ exports: { ".": built, "./x": { source } } }, true, false],
    [{ exports: { ".": built, "./x": "./src/x.tsx" } }, true, true],
    [{ exports: { ".": { source: null, default: source } } }, false, true],
    [{ exports: [{ source }, built] }, true, false],
    [{ exports: { ".": [{ source }, built] } }, true, false],
    [{ exports: { types: "./index.d.ts", default: built } }, false, false],
    [{ exports: "./lib/index.d.mts" }, false, false],
    [{ exports: "./src/Widget.D.ts" }, true, true],
    [{ exports: "./src/sheet.d.css.ts" }, false, false],
    [{ exports: "./src/sheet.d.css.mts" }, true, true],
    [{ exports: {} }, false, false],
    [{ exports: null }, false, false],
    [{ main: "./src/index.mts" }, true, true],
    [{ main: built }, false, false],
    [{}, false, false],
    ["null", false, false],
    ["{", false, false],
  ] as const) {
    write("lib/package.json", manifest);
    assert.deepEqual(
      [seeds(["--conditions=source"]), seeds([])],
      [active ? [lib] : [], plain ? [lib] : []],
      JSON.stringify(manifest),
    );
  }

  // 2. Every spelling, from the command line and from NODE_OPTIONS.
  write("lib/package.json", { exports: { source, default: built } });
  for (const [found, execArgv, nodeOptions] of [
    [true, ["--conditions", "source"]],
    [true, ["-C", "source"]],
    [true, ["--conditions=other", "--conditions=source"]],
    [true, [], "--no-warnings --conditions=source"],
    [true, [], '--require "./a b.cjs" -C "source"'],
    // Node groups by double quotes only, and one option names one condition.
    [false, [], "--conditions='source'"],
    [false, ["--conditions=other,source"]],
    // It joins a value to a long option alone.
    [false, ["-C=source"]],
    [false, ["--conditions"]],
    [false, ["source"]],
    [false, ["--conditions=sources"]],
    [false, [], '--title "-C source"'],
  ] as [boolean, string[], string?][])
    assert.deepEqual(
      seeds(execArgv, nodeOptions),
      found ? [lib] : [],
      JSON.stringify([execArgv, nodeOptions]),
    );

  // 3. A package keeps its manifest up to two folders above its config.
  write("lib/package.json", { exports: source });
  const deep = write("lib/configs/build/tsconfig.json", {
    references: [{ path: "../../../app" }, { path: "../.." }],
  });
  const deeper = write("lib/one/two/three/tsconfig.json", {});
  const installed = write("node_modules/dep/tsconfig.json", {});
  write("node_modules/dep/package.json", { main: source });
  const broken = write("lib/broken.json", "{");
  const workspace = write("workspace/tsconfig.json", {
    references: [
      null,
      {},
      { path: 1 },
      { path: "../absent" },
      { path: "../lib/one" },
      { path: path.dirname(installed) },
      { path: "../lib/one/two/three" },
      { path: "../lib/configs/build/tsconfig.json" },
      { path: "../lib/broken.json" },
      { path: "../lib" },
      { path: "." },
    ],
  });
  assert.deepEqual(
    seeds([], undefined, workspace).sort(),
    [broken, deep, lib].sort(),
  );
  assert.ok(!seeds([], undefined, workspace).includes(deeper));
  assert.deepEqual(seeds([], undefined, path.join(root, "absent.json")), []);
}
