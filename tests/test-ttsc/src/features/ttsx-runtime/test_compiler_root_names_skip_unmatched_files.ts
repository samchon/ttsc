import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { readJsoncFile } from "../../../../../packages/ttsc/src/compiler/internal/project/readJsoncFile";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a runtime build's directory proof keeps selectable names and the
 * derived source root, and ignores a file the compiler would not select.
 *
 * Recording every directory name rebuilt a project when a note was added beside
 * a source (samchon/ttsc#2154). Reading the project's own options alone missed
 * a JavaScript root under an inherited `allowJs`, or under the one that a
 * `jsconfig.json` implies (samchon/ttsc#2460).
 *
 * 1. Filter one listing under each owner and value of the options that decide:
 *    TypeScript names always stay, a restated option keeps every name.
 * 2. Add that markdown file under a project with no rootDir, then a source in a
 *    folder below whose name begins with two dots, and assert the derived
 *    source root is unchanged.
 * 3. Move the root with a sibling directory, then add files inside it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter and root walk read a temporary project. The inspector counts containment checks with the same directories and different file counts.
 * @evidence contracts/testing.md#independent-expectations Selectable extensions and the common directory of the selected files are the expected answers, taken from the config the fixture writes.
 * @evidence contracts/testing.md#distinguishing-cases Inherited, own, reset and restated options, an unmatched file, and a matching file that changes the common directory are separate.
 * @evidence contracts/testing.md#execution-ownership The case disconnects the inspector and removes the temporary directory in finally blocks. No compiler starts.
 */
export async function test_compiler_root_names_skip_unmatched_files(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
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
    const base = path.join(root, "base.json");
    const names = ["a.ts", "a.tsx", "a.mts", "a.cts", "a.D.TS", "a.md"];
    const scripts = ["b.js", "b.jsx", "b.mjs", "b.cjs"];
    const selected = (
      inherited: object,
      own: object = {},
      args: string[] = [],
    ): string => {
      fs.writeFileSync(base, JSON.stringify(inherited));
      fs.writeFileSync(config, JSON.stringify({ include: ["src"], ...own }));
      const kept = CompilerRootNames.select(
        [...names, ...scripts, "c.json"],
        CompilerRootNames.extensions([base, config], args),
      );
      const kinds = [
        scripts.every((name) => kept.includes(name)) ? "js" : "",
        kept.includes("c.json") ? "json" : "",
        kept.includes("a.md") ? "all" : "",
      ].filter((kind) => kind !== "");
      assert.deepEqual(
        kept.filter((name) => /\.[cm]?tsx?$/i.test(name)),
        names.slice(0, -1),
      );
      assert.equal(
        kept.length,
        names.length -
          (kinds.includes("all") ? 0 : 1) +
          (kinds.includes("js") ? scripts.length : 0) +
          (kinds.includes("json") ? 1 : 0),
      );
      return kinds.join(" ");
    };
    const options = (compilerOptions: object) => ({ compilerOptions });
    const json = { include: ["src", "src/*.json"] };
    for (const [expected, inherited, own, args] of [
      ["", {}],
      ["js", options({ allowJs: true })],
      ["js", {}, options({ allowJs: true })],
      ["js", options({ checkJs: true })],
      ["", options({ allowJs: true }), options({ allowJs: false })],
      ["", options({ checkJs: true }), options({ allowJs: false })],
      ["", options({ allowJs: "true" })],
      ["json", options({ resolveJsonModule: true })],
      ["json", {}, json],
      ["", json, {}],
      ["", options({ resolveJsonModule: false }), json],
      ["js json all", {}, {}, ["--allowJs", "true"]],
      ["js json all", {}, {}, ["-CHECKJS=true"]],
      ["js json all", {}, {}, ["--resolveJsonModule"]],
      ["", {}, {}, ["--allowJsx", "allowJs"]],
    ] as [string, object, object?, string[]?][])
      assert.equal(
        selected(inherited, own, args),
        expected,
        JSON.stringify([inherited, own, args]),
      );
    // The compiler allows JavaScript in each config named `jsconfig.json`.
    for (const [expected, ...chain] of [
      [true, ["jsconfig.json", {}]],
      [true, ["jsconfig.json", { checkJs: false }]],
      [false, ["jsconfig.json", { allowJs: false }]],
      [true, ["jsconfig.json", { allowJs: null }]],
      [false, ["base.json", {}], ["jsconfig.json", { allowJs: null }]],
      [true, ["base.json", { allowJs: false }], ["jsconfig.json", {}]],
      [true, ["jsconfig.json", {}], ["tsconfig.json", {}]],
      [false, ["jsconfig.json", {}], ["tsconfig.json", { allowJs: false }]],
      [false, ["jsconfig.base.json", {}]],
    ] as [boolean, ...[string, object][]][]) {
      for (const [name, compilerOptions] of chain)
        fs.writeFileSync(
          path.join(root, name),
          JSON.stringify({ compilerOptions, include: ["src"] }),
        );
      assert.equal(
        CompilerRootNames.extensions(
          chain.map(([name]) => path.join(root, name)),
        )?.includes(".js"),
        expected,
        JSON.stringify(chain),
      );
    }
    fs.writeFileSync(base, "{");
    assert.equal(CompilerRootNames.extensions([base, config]), undefined);
    assert.equal(CompilerRootNames.extensions([]), undefined);
    const sourceRoot = (chain: string[]) =>
      CompilerRootNames.sourceRoot(chain, readJsoncFile);
    for (const [compilerOptions, fixed] of [
      [{ rootDir: "src" }, true],
      [{ composite: true }, true],
      [{ composite: false }, false],
    ] as const) {
      fs.writeFileSync(base, JSON.stringify({ compilerOptions }));
      assert.equal(
        sourceRoot([base, config]) === undefined,
        fixed,
        JSON.stringify(compilerOptions),
      );
    }
    fs.writeFileSync(config, JSON.stringify({ include: ["src"] }));
    const before = sourceRoot([config]);
    fs.writeFileSync(path.join(root, "src", "notes.md"), "note\n");
    assert.equal(sourceRoot([config]), before);
    fs.mkdirSync(path.join(root, "src", "..shared"));
    fs.writeFileSync(
      path.join(root, "src", "..shared", "inner.ts"),
      "export const inner = 1;\n",
    );
    // No wildcard enters a hidden folder, so the pattern names it.
    const hidden = "src/..shared/*";
    for (const include of [
      ["src", hidden],
      [hidden, "src"],
    ]) {
      fs.writeFileSync(config, JSON.stringify({ include }));
      assert.equal(sourceRoot([config]), before, include.join());
    }
    fs.writeFileSync(config, JSON.stringify({ include: [hidden] }));
    assert.equal(sourceRoot([config]), path.join(root, "src", "..shared"));
    fs.mkdirSync(path.join(root, "other"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "other", "extra.ts"),
      "export const extra = 1;\n",
    );
    fs.writeFileSync(
      config,
      JSON.stringify({ compilerOptions: {}, include: ["src", "other"] }),
    );
    assert.notEqual(sourceRoot([config]), before);
    const session = new Session();
    session.connect();
    try {
      await session.post("Profiler.enable");
      await session.post("Profiler.startPreciseCoverage", {
        callCount: true,
        detailed: false,
      });
      const measure = async () => {
        const parsed = readJsoncFile(config);
        let reads = 0;
        await session.post("Profiler.takePreciseCoverage");
        const common = CompilerRootNames.sourceRoot([config], () => {
          ++reads;
          return parsed;
        });
        const { result } = await session.post("Profiler.takePreciseCoverage");
        assert.equal(common, root);
        const checks = result
          .filter(({ url }) => url.endsWith("/isPathWithin.ts"))
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === "isPathWithin")
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
        assert.ok(checks > 0);
        return { checks, reads };
      };
      const small = await measure();
      for (let i = 0; i < 64; i++)
        fs.writeFileSync(path.join(root, "other", `extra-${i}.ts`), "");
      assert.deepEqual(await measure(), small, "root work grew per file");
      assert.ok(small.reads <= 2);
      await session.post("Profiler.stopPreciseCoverage");
    } finally {
      session.disconnect();
    }
    fs.mkdirSync(path.join(root, "scripts"));
    fs.writeFileSync(path.join(root, "scripts", "run.js"), "");
    for (const [name, expected] of [
      ["tsconfig.json", path.join(root, "src")],
      ["jsconfig.json", root],
    ] as const) {
      const file = path.join(root, name);
      fs.writeFileSync(file, JSON.stringify({ include: ["src", "scripts"] }));
      assert.equal(sourceRoot([file]), expected, name);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
