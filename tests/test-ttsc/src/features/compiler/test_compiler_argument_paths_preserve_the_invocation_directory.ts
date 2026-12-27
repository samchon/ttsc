import assert from "node:assert/strict";
import path from "node:path";

import { privateRuntimeRootDir } from "../../../../../packages/ttsc/src/compiler/internal/build/privateRuntimeRootDir";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { readEffectiveCompilerOptions } from "../../../../../packages/ttsc/src/compiler/internal/readEffectiveCompilerOptions";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { parseTtsxCLI } from "../../../../../packages/ttsc/src/launcher/internal/parseTtsxCLI";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies compiler path operands keep their original anchor (#3549). A nested
 * response file and its enclosing response can live in different directories.
 *
 * 1. Select a config through two response files using the compiler directory.
 * 2. Check project and output options separately from the program entry.
 * 3. Resolve a private root with a literal base and a config template as data.
 *
 * @evidence contracts/testing.md#behavioral-verification The real selection reads both responses and the winning config. Launcher arguments and private roots exercise the other command consumers.
 * @evidence contracts/testing.md#independent-expectations The fixture places each file at one known path. No path conversion from the implementation builds the expected names.
 * @evidence contracts/testing.md#distinguishing-cases A nested response and a project use different directories. An entry, a config template and a native base retain their literal spelling.
 * @evidence contracts/testing.md#execution-ownership The unit owns temporary responses and configs and invokes no compiler.
 */
export function test_compiler_argument_paths_preserve_the_invocation_directory(): void {
  const cwd = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": "{}",
      "project/tsconfig.json": "{}",
      "options/outer.rsp": "@nested\\flags.rsp",
      "nested/flags.rsp": "--project project\\tsconfig.json",
    }),
  );
  const ledger = new TestFailureLedger();
  ledger.row("nested compiler response paths", () => {
    const selected = CompilerProjectSelection.read({
      cwd,
      passthrough: ["@options/outer.rsp"],
    });
    const expected = path.join(cwd, "project/tsconfig.json");
    assert.equal(selected.project.path, expected);
    assert.deepEqual(
      [...selected.observations.keys()],
      [path.join(cwd, "options/outer.rsp"), path.join(cwd, "nested/flags.rsp")],
    );
    assert.deepEqual(selected.args, ["@options/outer.rsp"]);
  });
  ledger.row("visible compiler path operands", () => {
    const config = "project\\tsconfig.json";
    const build = parseTtscBuildArgs(["-p", config, "--outDir", "out\\js"]);
    assert.equal(build.tsconfig, "project/tsconfig.json");
    assert.equal(build.outDir, "out/js");
    const runtime = parseTtsxCLI(["-P", config, "src\\main.ts"]);
    assert.ok(typeof runtime !== "string");
    assert.equal(runtime.project, "project/tsconfig.json");
    assert.equal(runtime.entry, "src\\main.ts");
  });
  ledger.row("private compiler root operand", () => {
    const base = path.join(cwd, "literal\\dir");
    assert.equal(
      privateRuntimeRootDir(base, "${configDir}\\src", false),
      path.join(base, "${configDir}", "src"),
    );
  });
  ledger.row("absolute compiler root operand", () => {
    const { project } = CompilerProjectSelection.read({ cwd });
    const effective = readEffectiveCompilerOptions(project, [
      "--rootDir",
      path.join(cwd, "project\\src"),
    ]);
    assert.equal(effective?.("rootDir"), path.join(cwd, "project/src"));
  });
  ledger.throwIfFailed("compiler argument paths lost their anchor");
}
