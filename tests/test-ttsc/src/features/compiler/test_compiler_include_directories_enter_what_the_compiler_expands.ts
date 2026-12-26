import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { compilerIncludeDirectories } from "../../../../../packages/ttsc/src/internal/compilerInput";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the directories the compiler-input rule descends into below an
 * include wildcard hold every file the compiler's expansion selects.
 *
 * The rule refuses descent into hidden and package directories and into a
 * literal `exclude`, because the compiler's matcher never enters them. A
 * refusal too many hides a source from the watch. The selections lie in
 * `include-expansion.json`, and the Go unit
 * `TestIncludePatternsSelectTheRecordedFiles` holds the compiler to them.
 *
 * 1. Check inherited paths and overlapping includes in both orders.
 * 2. For each recorded project, walk every directory the rule descends into and
 *    require each selected file, and nothing else after a wildcard alone.
 *
 * @evidence contracts/testing.md#behavioral-verification Count the bases supplied to every walk and check recursion and literal exceptions. The same reader drives a real walk of the shared fixture.
 * @evidence contracts/testing.md#independent-expectations Recorded selections also bind the compiler library. Literal inherited paths distinguish the preset from the consuming project.
 * @evidence contracts/testing.md#distinguishing-cases Hidden, package, excluded and same-named nested directories sit beside plain ones; a wildcard alone and literals naming a hidden directory and `node_modules` separate refused descent from required descent; a preset's include and exclude, overridden by null, separate member ownership from the first array in the chain.
 * @evidence contracts/testing.md#execution-ownership One source unit in one temporary fixture; it runs no compiler.
 */
export function test_compiler_include_directories_enter_what_the_compiler_expands(): void {
  const { files, projects } = JSON.parse(
    fs.readFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "packages/ttsc/test/fixtures/unit/include-expansion.json",
      ),
      "utf8",
    ),
  ) as {
    files: string[];
    projects: {
      config: object;
      exact?: boolean;
      name: string;
      preset?: object;
      selected: string[];
    }[];
  };
  const root = TestProject.physicalPath(
    TestProject.createProject(
      Object.fromEntries(files.map((file) => [file, "export {};\n"])),
    ),
  );
  const config = path.join(root, "tsconfig.json");
  const base = path.join(root, "presets", "base.json");
  fs.mkdirSync(path.dirname(base));
  const inherited = compilerIncludeDirectories([base, config], [], (file) =>
    file === base
      ? {
          files: ["..\\src\\a.ts"],
          include: ["${configDir}\\src\\visible"],
          compilerOptions: {
            types: ["*"],
            typeRoots: ["types\\local", "${configDir}\\types"],
          },
        }
      : {},
  );
  assert.deepEqual(
    inherited?.includes,
    [{ base: path.join(root, "src", "visible"), recursive: true }],
    "config separators changed the include base",
  );
  assert.deepEqual(inherited?.files, [path.join(root, "src", "a.ts")]);
  assert.deepEqual(inherited?.typeRoots, [
    path.join(root, "presets", "types", "local"),
    path.join(root, "types"),
  ]);
  for (const pair of [
    ["lib.v1", "lib.v1/**/*.ts"],
    ["lib.v1/**/*.ts", "lib.v1"],
  ]) {
    const include = [
      "src/**/*.ts",
      ...pair,
      "./src/**/*.tsx",
      "src/**/.hidden/*",
      "src/**/node_modules/**/*",
      "src/visible/**/*",
      "Src/*.ts",
      "single.ts",
    ];
    const plan = compilerIncludeDirectories([config], [], () => ({ include }));
    assert.ok(plan);
    assert.deepEqual(
      plan.includes,
      [
        { base: path.join(root, "src"), recursive: true },
        { base: path.join(root, "lib.v1"), recursive: true },
        { base: path.join(root, "src", "visible"), recursive: true },
        { base: path.join(root, "Src"), recursive: true },
        { base: path.join(root, "single.ts"), recursive: false },
      ],
      "repeated include base or lost recursion",
    );
    assert.ok(plan.descends(path.join(root, "src"), ".hidden"));
    assert.ok(plan.descends(path.join(root, "src"), "node_modules"));
  }
  for (const project of projects) {
    fs.writeFileSync(base, JSON.stringify(project.preset ?? {}));
    fs.writeFileSync(config, JSON.stringify(project.config));
    const declared = compilerIncludeDirectories(
      project.preset === undefined ? [config] : [base, config],
      [],
    );
    assert.ok(declared !== undefined, project.name);
    const found = new Set<string>();
    const visit = (directory: string, recursive: boolean): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true }))
        if (entry.name.endsWith(".ts"))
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
    const walked = [...found].sort();
    if (project.exact === true)
      assert.deepEqual(walked, project.selected, project.name);
    else
      assert.deepEqual(
        project.selected.filter((file) => !found.has(file)),
        [],
        `${project.name}: ${walked.join(", ")}`,
      );
  }
}
