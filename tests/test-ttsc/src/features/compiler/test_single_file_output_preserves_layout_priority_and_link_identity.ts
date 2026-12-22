import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { resolveSingleFileOutput } from "../../../../../packages/ttsc/src/launcher/internal/resolveSingleFileOutput";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies positional output layout follows option priority and physical roots.
 *
 * Project output mirrors rootDir, CLI output mirrors cwd, and absent output
 * configuration leaves the product adjacent to its source. A junction must
 * preserve the project's physical source layout rather than flatten it.
 *
 * 1. Resolve nested sources and native module suffixes in one project.
 * 2. Contrast configured output, CLI override, absent rootDir and adjacent output.
 * 3. Resolve the same source through a junction and outside the configured layout.
 * 4. Resolve a JSX source under each configured mode and forwarded value: the last
 *    separate value wins, a reset clears the mode, an attached one is none, and
 *    the caller's arguments stay. Clear the configured output directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual resolveSingleFileOutput against authored config/source files and a real directory junction. Literal paths distinguish project-rootDir mirroring from CLI-cwd mirroring, absent-rootDir layout, adjacent fallback, native module suffixes and basename placement outside the selected layout.
 * @evidence contracts/testing.md#independent-expectations Expected path components encode the supported output contract directly: project dist/nested differs from CLI single/src/nested, a missing rootDir uses the project root, absent outDir leaves source-adjacent output, mts/cts use mjs/cjs, and an outside-layout source uses its basename, including explicit output when the source is above cwd or on another volume. Physical project output and lexical CLI cwd output have independently authored expected roots. TypeScript keeps JSX as .jsx only for preserve; react-native writes .js.
 * @evidence contracts/testing.md#distinguishing-cases Covers configured and CLI output priority, nested sources, mts/cts suffixes, absent rootDir, absent outDir, parent/sibling sources with relative and absolute explicit destinations, multiple parent components and native module suffixes, malformed config fallback, an already-selected project instead of a stale locator, a junction alias, an external file with explicit config, a src-prefix near miss outside rootDir, and each JSX mode against both override directions, a reset, repeated values in both orders and near-miss spellings. It checks path selection only; the emit and its copy belong to test_single_file_emit_answers_with_the_output_of_that_file.
 * @evidence contracts/testing.md#execution-ownership This discoverable source unit invokes the output resolver directly with one temporary workspace and a real filesystem alias. It starts no native producer or consumer process and removes its owned workspace in finally after collecting independent case failures.
 */
export function test_single_file_output_preserves_layout_priority_and_link_identity(): void {
  const baseline = {
    compilerOptions: { module: "commonjs", outDir: "dist", rootDir: "src" },
    include: ["src"],
  };
  const workspace = TestProject.physicalPath(
    TestProject.createProject({
      "project/tsconfig.json": JSON.stringify(baseline),
      "project/src/nested/main.ts": "export const value = 1;\n",
      "project/src/nested/module.mts": "export const value = 1;\n",
      "project/src/nested/module.cts": "export const value = 1;\n",
      "project/src-extra.ts": "export const value = 1;\n",
      "external/other.ts": "export const value = 1;\n",
    }),
  );
  const root = path.join(workspace, "project");
  const alias = path.join(workspace, "alias");
  const configPath = path.join(root, "tsconfig.json");
  const file = path.join(root, "src/nested/main.ts");
  const failures: Error[] = [];
  const check = (name: string, action: () => void): void => {
    try {
      action();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  try {
    fs.symlinkSync(root, alias, "junction");
    for (const [name, options, expected] of [
      [
        "configured rootDir",
        { cwd: root, file },
        path.join(root, "dist/nested/main.js"),
      ],
      [
        "CLI outDir priority",
        { cwd: root, file, cliOutDir: "single" },
        path.join(root, "single/src/nested/main.js"),
      ],
      [
        "physical junction layout",
        { cwd: alias, file: path.join(alias, "src/nested/main.ts") },
        path.join(root, "dist/nested/main.js"),
      ],
      [
        "lexical CLI cwd",
        {
          cwd: alias,
          file: path.join(alias, "src/nested/main.ts"),
          cliOutDir: "single",
        },
        path.join(alias, "single/src/nested/main.js"),
      ],
      [
        "MTS output",
        { cwd: root, file: path.join(root, "src/nested/module.mts") },
        path.join(root, "dist/nested/module.mjs"),
      ],
      [
        "CTS output",
        { cwd: root, file: path.join(root, "src/nested/module.cts") },
        path.join(root, "dist/nested/module.cjs"),
      ],
      [
        "outside layout",
        {
          cwd: root,
          file: path.join(workspace, "external/other.ts"),
          tsconfig: "tsconfig.json",
        },
        path.join(root, "dist/other.js"),
      ],
      [
        "rootDir prefix near miss",
        {
          cwd: root,
          file: path.join(root, "src-extra.ts"),
          tsconfig: "tsconfig.json",
        },
        path.join(root, "dist/src-extra.js"),
      ],
    ] as const)
      check(name, () =>
        assert.equal(resolveSingleFileOutput(options), expected),
      );
    for (const cwd of [
      path.join(root, "tools"),
      path.join(root, "tools/deep"),
    ]) {
      for (const cliOutDir of ["single", path.join(workspace, "explicit")]) {
        check(
          "explicit root contains source above cwd / " + cwd + cliOutDir,
          () => {
            assert.equal(
              resolveSingleFileOutput({
                cwd,
                file,
                cliOutDir,
                tsconfig: configPath,
              }),
              path.resolve(cwd, cliOutDir, "main.js"),
            );
          },
        );
      }
    }
    for (const [file, name] of [
      [path.join(workspace, "external/other.ts"), "other.js"],
      [path.join(root, "src-extra.ts"), "src-extra.js"],
      [path.join(root, "src/nested/module.mts"), "module.mjs"],
      [path.join(root, "src/nested/module.cts"), "module.cjs"],
    ]) {
      check("explicit outside-layout basename / " + name, () => {
        assert.equal(
          resolveSingleFileOutput({
            cwd: path.join(root, "src/nested-prefix"),
            file: file!,
            cliOutDir: "single",
            tsconfig: configPath,
          }),
          path.join(root, "src/nested-prefix/single", name!),
        );
      });
    }
    if (process.platform === "win32") {
      const volume =
        path.parse(root).root.toLowerCase() === "z:\\" ? "Y:\\" : "Z:\\";
      check("explicit cross-volume basename", () => {
        assert.equal(
          resolveSingleFileOutput({
            cwd: root,
            file: path.join(volume, "external/main.ts"),
            cliOutDir: "single",
            tsconfig: configPath,
          }),
          path.join(root, "single/main.js"),
        );
      });
    }
    check(
      "selected project owns placement without reparsing old locator",
      () => {
        const selectedConfig = path.join(
          workspace,
          "selected",
          "tsconfig.json",
        );
        fs.mkdirSync(path.dirname(selectedConfig));
        fs.writeFileSync(
          selectedConfig,
          JSON.stringify({
            compilerOptions: { outDir: "products", rootDir: "../project/src" },
            files: ["../project/src/nested/main.ts"],
          }),
        );
        const selected = readProjectConfig({
          cwd: root,
          tsconfig: selectedConfig,
        });
        const options = { cwd: root, file, tsconfig: "missing.json" };
        assert.equal(
          resolveSingleFileOutput(options, selected),
          path.join(workspace, "selected/products/nested/main.js"),
        );
        assert.equal(
          resolveSingleFileOutput(
            { ...options, cliOutDir: "single" },
            selected,
          ),
          path.join(root, "single/src/nested/main.js"),
        );
        assert.equal(options.tsconfig, "missing.json");
      },
    );
    // 4. The configured JSX mode, and what each forwarded value makes of it.
    for (const [jsx, passthrough, output] of [
      [undefined, [], "view.js"],
      [undefined, ["--jsx=preserve"], "view.js"],
      [undefined, ["--jsx", "preserve"], "view.jsx"],
      ["preserve", [], "view.jsx"],
      ["react-native", [], "view.js"],
      ["preserve", ["--jsx", "react-native"], "view.js"],
      ["react-native", ["--jsx", "preserve"], "view.jsx"],
      ["react-native", ["-JsX", "PRESERVE"], "view.jsx"],
      ["preserve", ["--jsx", "preserve", "--jsx", "react-native"], "view.js"],
      [
        "react-native",
        ["--jsx", "react-native", "--jsx", "preserve"],
        "view.jsx",
      ],
      ["preserve", ["--jsx=react-native"], "view.jsx"],
      ["react-native", ["--jsx=preserve"], "view.js"],
      ["react-native", ["--jsx2", "preserve"], "view.js"],
      ["preserve", ["--jsx", "null"], "view.js"],
    ] as const)
      for (const source of ["view.tsx", "view.jsx"])
        check(JSON.stringify({ jsx, passthrough, source }), () => {
          fs.writeFileSync(
            configPath,
            JSON.stringify({
              ...baseline,
              compilerOptions: { ...baseline.compilerOptions, jsx },
            }),
          );
          const forwarded = [...passthrough];
          assert.equal(
            resolveSingleFileOutput({
              cwd: root,
              file: path.join(root, "src", source),
              passthrough: forwarded,
            }),
            path.join(root, "dist", output),
          );
          assert.deepEqual(forwarded, passthrough);
        });
    check("a cleared outDir", () => {
      fs.writeFileSync(configPath, JSON.stringify(baseline));
      assert.equal(
        resolveSingleFileOutput({
          cwd: root,
          file,
          passthrough: ["--outDir", "null"],
        }),
        path.join(root, "src/nested/main.js"),
      );
    });
    for (const [name, config, expected] of [
      [
        "absent rootDir",
        {
          compilerOptions: { module: "commonjs", outDir: "dist" },
          include: ["src"],
        },
        path.join(root, "dist/src/nested/main.js"),
      ],
      [
        "adjacent output",
        { compilerOptions: { module: "commonjs" }, include: ["src"] },
        path.join(root, "src/nested/main.js"),
      ],
    ] as const)
      check(name, () => {
        fs.writeFileSync(configPath, JSON.stringify(config));
        assert.equal(resolveSingleFileOutput({ cwd: root, file }), expected);
      });
    check("malformed config fallback", () => {
      fs.writeFileSync(configPath, "{ broken config");
      assert.equal(
        resolveSingleFileOutput({ cwd: root, file }),
        path.join(root, "src/nested/main.js"),
      );
    });
    if (failures.length !== 0)
      throw new AggregateError(failures, "positional output layout failures");
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}
