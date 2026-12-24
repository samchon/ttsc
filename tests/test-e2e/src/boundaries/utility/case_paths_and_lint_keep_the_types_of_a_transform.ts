import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";
import { nativePluginSource } from "../../internal/ttsc/internal/plugin-corpus";

/**
 * Verifies a transform reads the types behind a path alias in a build whose
 * check `@ttsc/lint` has already done.
 *
 * The launcher then emits with `--noCheck`. The checker resolved the alias only
 * after `@ttsc/paths` had rewritten it, so the type was `any` and typia wrote
 * validators that accept everything (samchon/ttsc#2911).
 *
 * 1. Build a project with lint, paths and a host that writes the members of a type
 *    argument, once as users do and once with `--noCheck false`.
 * 2. Require from the host that only the first build emitted without a check.
 * 3. Require the members of the interface, the rewritten import and equal files.
 *
 * @evidence contracts/testing.md#behavioral-verification The packed launcher runs the lint check and the transform host, and the JavaScript and declarations on disk are compared.
 * @evidence contracts/testing.md#independent-expectations The authored interface fixes both descriptions. The host states the option its Program was loaded with, so a build that checked again cannot stand for the unchecked one.
 * @evidence contracts/testing.md#distinguishing-cases One type is named through the alias and one is inferred from an aliased value. The build with a check has the right types in any case.
 * @evidence contracts/testing.md#execution-ownership The utility/paths-checked-types boundary passes the installed launcher and a tracked child root of the compiler project.
 * @evidence contracts/e2e.md#necessary-boundary Only the launcher decides that a passed lint check lets the transform host skip its own. Go units cover what the driver does with that option.
 * @evidence contracts/e2e.md#shared-execution Lint with the demo contributor and the driver host with paths are the binaries of utility/lint-transport and utility/paths-raw-host in the same plugin cache, so no plugin is compiled for this case.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The project is its own, and the output directory is removed between the two builds.
 * @evidence contracts/e2e.md#preserved-coverage The raw emit of the same host stays with utility/paths-raw-host.
 */
export function case_paths_and_lint_keep_the_types_of_a_transform(
  root: string,
  run: (args: string[]) => SpawnSyncReturns<string>,
): void {
  TestProject.writeFiles(root, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        types: [],
        strict: true,
        declaration: true,
        paths: { "@lib/*": ["./src/lib/*"] },
        outDir: "dist",
        rootDir: "src",
        // The position of a linked plugin belongs to the identity of its host
        // binary, so paths comes first as in utility/paths-raw-host.
        plugins: [
          { transform: "@ttsc/paths" },
          { transform: "./plugins/driver-host.cjs", describe: true },
          { transform: "@ttsc/lint" },
        ],
      },
      include: ["src"],
    }),
    "lint.config.json": JSON.stringify({
      plugins: { demo: "lint-contributor-demo" },
      rules: { "no-var": "warning" },
    }),
    "plugins/driver-host.cjs": `module.exports = () => ({
  name: "driver-host",
  source: ${JSON.stringify(nativePluginSource("raw-linked-host"))},
});
`,
    "src/lib/shape.ts": `export interface Shape {
  id: string;
  open: boolean;
}
export const make = (): Shape => ({ id: "a", open: true });
`,
    "src/main.ts": `import { type Shape, make } from "@lib/shape";
declare function describe<T>(): string;
export const made = make();
export const named = describe<Shape>();
export var inferred = describe<typeof made>();
`,
  });
  TestUtilityPlugins.seedPackages(root, ["lint", "paths"]);
  fs.symlinkSync(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "lint",
      "test",
      "lint-contributor-demo",
    ),
    path.join(root, "node_modules", "lint-contributor-demo"),
    "junction",
  );

  const dist = path.join(root, "dist");
  const build = (noCheck: boolean, args: string[]): Record<string, string> => {
    fs.rmSync(dist, { force: true, recursive: true });
    const result = run(["--cwd", root, "--emit", ...args]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /\[no-var\]/);
    assert.ok(
      result.stdout.includes(`driver-host: noCheck ${noCheck}\n`),
      result.stdout,
    );
    return Object.fromEntries(
      ["main.js", "main.d.ts", "lib/shape.js", "lib/shape.d.ts"].map((file) => [
        file,
        fs.readFileSync(path.join(dist, file), "utf8"),
      ]),
    );
  };
  const unchecked = build(true, []);
  const main = unchecked["main.js"]!;
  assert.match(main, /const named = "id: string; open: boolean"/);
  assert.match(main, /var inferred = "id: string; open: boolean"/);
  assert.match(main, /from "\.\/lib\/shape\.js"/);
  assert.deepEqual(unchecked, build(false, ["--noCheck", "false"]));
}
