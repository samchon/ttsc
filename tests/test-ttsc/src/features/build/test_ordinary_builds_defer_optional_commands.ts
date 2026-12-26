import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import ts from "ts-legacy";

import type { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import type { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies project builds defer single-file and runtime emit work (#3308).
 *
 * 1. Load fresh command and build entries and record their requests.
 * 2. Check and emit a project without selecting any optional command.
 * 3. Emit one source, then request a private incremental runtime build.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher, build entry and execution engine resolve one another through a local module table. Their other requests use the unit loader. An authored compiler answers the commands and writes the files.
 * @evidence contracts/testing.md#independent-expectations A project has no positional output or cleanup request. Only the private build asks the traced engine for ownership and incremental state. The serving path unit also checks transitive static imports.
 * @evidence contracts/testing.md#distinguishing-cases Initial evaluation, analysis and project emit avoid optional owners. The positional command and runtime build must reach the deferred owners and write their distinct outputs.
 * @evidence contracts/testing.md#execution-ownership This unit owns its three module instances and temporary project. It neither changes the module cache nor starts a compiler.
 */
export function test_ordinary_builds_defer_optional_commands(): void {
  const source = path.join(TestProject.WORKSPACE_ROOT, "packages/ttsc/src");
  const loaded = new Set<string>();
  const local = new Map<string, object>();
  const load = <T extends object>(name: string): T => {
    const file = path.join(source, name);
    const require = createRequire(file);
    const javascript = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    const entry = {} as T;
    local.set(file, entry);
    compileFunction(javascript, ["exports", "require"])(entry, (id: string) => {
      loaded.add(id);
      const target = path.resolve(path.dirname(file), id + ".ts");
      return local.get(target) ?? require(id);
    });
    return entry;
  };
  const plain = (): void =>
    assert.deepEqual(
      [
        "../../compiler/internal/runSingleFileEmit",
        "./resolveSingleFileOutput",
        "../../internal/unpluginState",
        "../../plugin/internal/source/legacyGlobalCacheTargets",
        "./RuntimeIncrementalState",
        "./runExternalEmitProvenance",
      ].filter((name) => loaded.has(name)),
      [],
      "ordinary build loaded optional modules",
    );
  load("compiler/internal/build/BuildExecution.ts");
  const build = load<{ runBuild: typeof runBuild }>(
    "compiler/internal/build/runBuild.ts",
  );
  const cli = load<{ runTtsc: typeof runTtsc }>("launcher/internal/runTtsc.ts");
  plain();

  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-launch-"));
  TestProject.writeFiles(root, {
    "tsconfig.json":
      '{"compilerOptions":{"rootDir":"src","outDir":"dist"},"include":["src"]}',
    "src/main.ts": "export const answer = 42;\n",
  });
  const compiler = new AuthoredCompiler(root);
  const run = (...args: string[]): void => {
    let stderr = "";
    const status = compiler.run(() =>
      cli.runTtsc(["--cwd", root, "--binary", compiler.binary, ...args], {
        stderr: { write: (text) => (stderr += text) },
        stdout: { write: () => {} },
      }),
    );
    assert.equal(status, 0, stderr);
    assert.ok(compiler.taken().length > 0);
  };
  const emitted = (file: string): void =>
    assert.match(fs.readFileSync(path.join(root, file), "utf8"), /answer/);
  run("-p", "tsconfig.json", "--noEmit");
  assert.ok(!fs.existsSync(path.join(root, "dist/main.js")));
  plain();
  run("-p", "tsconfig.json");
  emitted("dist/main.js");
  plain();
  run("src/main.ts", "--outDir", "selected");
  emitted("selected/src/main.js");
  assert.ok(loaded.has("../../compiler/internal/runSingleFileEmit"));
  assert.ok(loaded.has("./resolveSingleFileOutput"));

  const outDir = path.join(root, "runtime");
  const result = compiler.run(() =>
    build.runBuild({
      cwd: root,
      binary: compiler.binary,
      tsconfig: "tsconfig.json",
      emit: true,
      forceEmitProvenance: true,
      isolateOutputsTo: outDir,
      outDir,
      runtimeIncrementalEmit: true,
    }),
  );
  assert.equal(result.status, 0, result.stderr);
  emitted("runtime/main.js");
  assert.ok(loaded.has("./RuntimeIncrementalState"));
  assert.ok(loaded.has("./runExternalEmitProvenance"));
}
