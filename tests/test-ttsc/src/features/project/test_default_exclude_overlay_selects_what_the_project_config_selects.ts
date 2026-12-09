import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { defaultExcludeOverlay } from "../../../../../packages/ttsc/src/compiler/internal/project/defaultExcludeOverlay";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";
import { listCompilerRootFiles } from "../../internal/listCompilerRootFiles";

/**
 * Verifies the overlay a build that moves its outputs compiles through selects
 * exactly the files the project's own config selects, and that none is made
 * where the original config already does.
 *
 * The compiler leaves out the output directories in effect when no `exclude`
 * takes effect, after the command line applies, so a build that forwards a
 * private `--outDir` selects the project's own outputs. The pinned compiler is
 * the oracle: the original config's listing is the project's selection.
 *
 * 1. Lay out sources, stale outputs in `dist` and `types`, and a `lib` directory a
 *    preset excludes.
 * 2. For a default include, a `${configDir}` include and output directory
 *    inherited from a preset in another directory, and a consumer whose null
 *    `exclude` drops its preset's, require the original config to list no
 *    output, the original with a private `--outDir` to list one, and the
 *    overlay, kept in another directory, with a private `--outDir` to list
 *    exactly what the original lists.
 * 3. Require the overlay to restate a reference and `files` beside an include
 *    against the original config.
 * 4. Require no overlay, and no read of the template options, when an `exclude`
 *    takes effect or the project selects by `files` alone, both decided before
 *    the output directories are read, or when no output directory lies below an
 *    include base.
 *
 * @evidence contracts/testing.md#behavioral-verification The exported overlay is written to disk and compiled by the workspace's pinned TypeScript-Go with a private output directory.
 * @evidence contracts/testing.md#independent-expectations The selection expectation is the compiler's own listing of the original config; the restated reference and files are the authored paths resolved against the fixture.
 * @evidence contracts/testing.md#distinguishing-cases Default and template includes, an inherited output directory, a null-overridden preset exclude, an explicit exclude, a files-only selection and an output outside the include separate an overlay that is needed from one that is not.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary fixture and runs the native compiler with no default library; nothing is emitted.
 */
export function test_default_exclude_overlay_selects_what_the_project_config_selects(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-default-exclude-overlay-"),
  );
  const write = (file: string, value: unknown): string => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      typeof value === "string" ? value : JSON.stringify(value),
    );
    return target;
  };
  for (const file of [
    "src/a.ts",
    "lib/c.ts",
    "dist/a.d.ts",
    "dist/old.d.ts",
    "types/b.d.ts",
  ])
    write(file, "export {};\n");
  const privateOut = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-overlay-private-")),
    "out",
  );
  const kept = path.join(root, "node_modules", ".cache", "overlay.json");
  const overlayOf = (tsconfig: string) => {
    const project = readProjectConfig({ cwd: root, tsconfig });
    const outputs = (["outDir", "declarationDir"] as const)
      .map((name) => project.compilerOptions[name])
      .filter((value): value is string => typeof value === "string");
    return defaultExcludeOverlay({
      configPaths: project.configPaths,
      tsconfig,
      templateOptions: () => {
        const restated: Record<string, unknown> = {};
        readProjectConfig({ cwd: root, tsconfig }, restated);
        return restated;
      },
      outputs: () => outputs,
    });
  };
  const selectsLikeOriginal = (tsconfig: string): void => {
    const original = listCompilerRootFiles(root, tsconfig);
    assert.ok(
      original.every((file) => !file.startsWith("dist/")),
      `the project's own selection leaves its outDir out: ${original}`,
    );
    assert.ok(
      listCompilerRootFiles(root, tsconfig, ["--outDir", privateOut]).some(
        (file) => file.startsWith("dist/"),
      ),
      "a private outDir lets the project's outputs in",
    );
    const overlay = overlayOf(tsconfig);
    assert.ok(overlay !== undefined);
    write(path.relative(root, kept), overlay);
    // An overlay is used only with a fixed root directory, which the compiler
    // would otherwise take from the overlay's directory.
    assert.deepEqual(
      listCompilerRootFiles(root, kept, [
        "--outDir",
        privateOut,
        "--rootDir",
        root,
      ]),
      original,
    );
  };

  // 2. Default include with both output directories.
  selectsLikeOriginal(
    write("tsconfig.json", {
      compilerOptions: {
        types: [],
        declaration: true,
        outDir: "dist",
        declarationDir: "types",
      },
    }),
  );
  // A template include and output directory inherited from another directory.
  write("presets/template.json", {
    compilerOptions: { outDir: "${configDir}/dist" },
    include: ["${configDir}"],
  });
  selectsLikeOriginal(
    write("template.tsconfig.json", {
      extends: "./presets/template.json",
      compilerOptions: { types: [] },
    }),
  );
  // A consumer's null exclude drops its preset's.
  write("presets/excluding.json", { exclude: ["../lib"] });
  const nulled = write("nulled.tsconfig.json", {
    extends: "./presets/excluding.json",
    compilerOptions: { types: [], outDir: "dist" },
    exclude: null,
  });
  assert.ok(listCompilerRootFiles(root, nulled).includes("lib/c.ts"));
  selectsLikeOriginal(nulled);

  // 3. A reference and files beside an include are restated.
  const referencing = overlayOf(
    write("referencing.tsconfig.json", {
      compilerOptions: { types: [], outDir: "dist" },
      include: ["**/*"],
      files: ["lib/c.ts"],
      references: [{ path: "./lib" }],
    }),
  );
  assert.ok(referencing !== undefined);
  assert.deepEqual(referencing.references, [{ path: path.join(root, "lib") }]);
  assert.deepEqual(referencing.files, [
    path.join(root, "lib", "c.ts").split(path.sep).join("/"),
  ]);

  // 4. No overlay is needed.
  const none = (
    config: Record<string, unknown>,
    name: string,
    readsOutputs: boolean,
  ): void => {
    const tsconfig = write(name, config);
    const project = readProjectConfig({ cwd: root, tsconfig });
    assert.equal(
      defaultExcludeOverlay({
        configPaths: project.configPaths,
        tsconfig,
        templateOptions: () => assert.fail("template options were read"),
        outputs: () =>
          readsOutputs
            ? [path.join(root, "dist")]
            : assert.fail("output directories were read"),
      }),
      undefined,
      name,
    );
  };
  none(
    {
      extends: "./presets/excluding.json",
      compilerOptions: { outDir: "dist" },
    },
    "excluded.tsconfig.json",
    false,
  );
  none(
    { compilerOptions: { outDir: "dist" }, files: ["src/a.ts"] },
    "files.tsconfig.json",
    false,
  );
  none(
    { compilerOptions: { outDir: "dist" }, include: ["src"] },
    "outside.tsconfig.json",
    true,
  );
}
