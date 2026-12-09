import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { compilerIncludeDirectories } from "../../../../../packages/ttsc/src/internal/compilerInput";
import { TestProject } from "../../../../utils/src/TestProject";
import { listCompilerRootFiles } from "../../internal/listCompilerRootFiles";

/**
 * Verifies the directories the compiler-input rule descends into below an
 * include wildcard hold every file the pinned compiler's expansion selects.
 *
 * The rule refuses descent into hidden and package directories and into a
 * literal `exclude`, because the compiler's matcher never enters them. Those
 * refusals restate the compiler's matcher, so only the compiler can tell
 * whether they still hold; it is the oracle here.
 *
 * 1. Lay out TypeScript sources, and nothing else, directly below a wildcard base,
 *    in plain, nested, hidden and package directories, and in an excluded
 *    directory and a same-named one deeper down.
 * 2. With `src/**\/*` and a literal `exclude`, walking every directory the rule
 *    descends into finds exactly the files the compiler selects.
 * 3. With patterns that name a hidden directory and `node_modules` after the
 *    wildcard, the walk still finds every file the compiler selects, those
 *    directories' files included.
 * 4. With a consumer whose null `include` and `exclude` keep its preset's from
 *    taking effect, the walk still finds every file the compiler selects, the
 *    preset-excluded file and one outside the preset's include among them.
 *
 * @evidence contracts/testing.md#behavioral-verification The workspace's pinned TypeScript-Go lists each configuration's root files, and the exported reader's include bases and descent decide the walk.
 * @evidence contracts/testing.md#independent-expectations Each expectation is the compiler's own listing, never a restated rule.
 * @evidence contracts/testing.md#distinguishing-cases Hidden, package, excluded and same-named nested directories sit beside plain ones; a wildcard alone and literals naming a hidden directory and `node_modules` separate refused descent from required descent; a preset's include and exclude, overridden by null, separate member ownership from the first array in the chain.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary fixture and runs the native compiler once per configuration, with no default library and nothing imported.
 */
export function test_compiler_include_directories_enter_what_the_compiler_expands(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-include-dirs-"),
  );
  for (const file of [
    "src/a.ts",
    "src/visible/b.ts",
    "src/visible/deep/c.ts",
    "src/.hidden/d.ts",
    "src/visible/.hidden/e.ts",
    "src/node_modules/pkg/f.ts",
    "src/bower_components/g.ts",
    "src/jspm_packages/h.ts",
    "src/excluded/i.ts",
    "src/visible/excluded/j.ts",
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "export {};\n");
  }
  const config = path.join(root, "tsconfig.json");
  const walk = (
    declared = compilerIncludeDirectories([config], []),
  ): string[] => {
    assert.ok(declared !== undefined);
    const found = new Set<string>();
    const visit = (directory: string, recursive: boolean): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true }))
        // Every fixture file has a name the expansion selects.
        if (entry.isFile())
          found.add(
            path
              .relative(root, path.join(directory, entry.name))
              .split(path.sep)
              .join("/"),
          );
        else if (
          entry.isDirectory() &&
          recursive &&
          declared.descends(directory, entry.name)
        )
          visit(path.join(directory, entry.name), true);
    };
    for (const include of declared.includes)
      visit(include.base, include.recursive);
    return [...found].sort();
  };
  const write = (include: string[]): string[] => {
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: { noEmit: true, types: [] },
        include,
        exclude: ["src/excluded"],
      }),
    );
    return listCompilerRootFiles(root, config);
  };

  // 2. A wildcard alone: the walk is the compiler's selection.
  const plain = write(["src/**/*"]);
  assert.deepEqual(plain, [
    "src/a.ts",
    "src/visible/b.ts",
    "src/visible/deep/c.ts",
    "src/visible/excluded/j.ts",
  ]);
  assert.deepEqual(walk(), plain);

  // 3. Literals naming a hidden directory and node_modules.
  const named = write([
    "src/**/*",
    "src/**/.hidden/*",
    "src/**/node_modules/**/*",
  ]);
  for (const file of [
    "src/.hidden/d.ts",
    "src/visible/.hidden/e.ts",
    "src/node_modules/pkg/f.ts",
  ])
    assert.ok(named.includes(file), `the compiler selects ${file}`);
  const walked = walk();
  for (const file of named)
    assert.ok(walked.includes(file), `the walk reaches ${file}`);

  // 4. A consumer whose null members take them from its preset.
  fs.mkdirSync(path.join(root, "presets"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "presets", "base.json"),
    JSON.stringify({
      include: ["../src/visible/**/*"],
      exclude: ["../src/excluded"],
    }),
  );
  fs.writeFileSync(
    config,
    JSON.stringify({
      extends: "./presets/base.json",
      compilerOptions: { noEmit: true, types: [] },
      include: null,
      exclude: null,
    }),
  );
  const reset = listCompilerRootFiles(root, config);
  for (const file of ["src/a.ts", "src/excluded/i.ts"])
    assert.ok(reset.includes(file), `the compiler selects ${file}`);
  const declared = compilerIncludeDirectories(
    [path.join(root, "presets", "base.json"), config],
    [],
  );
  assert.ok(declared !== undefined);
  const resetWalk = walk(declared);
  for (const file of reset)
    assert.ok(resetWalk.includes(file), `the walk reaches ${file}`);
}
