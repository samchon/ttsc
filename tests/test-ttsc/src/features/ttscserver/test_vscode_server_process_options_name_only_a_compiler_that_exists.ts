import assert from "node:assert/strict";
import path from "node:path";

import { serverProcessOptions } from "../../../../../packages/vscode/src/serverResolution";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the VS Code extension names a project's own compiler to its server.
 *
 * The native server needs the TypeScript-Go executable of the project it
 * serves. Where the project has none, the launcher owns the fallback, so the
 * extension must not invent an override.
 *
 * 1. Ask without a directory and with an empty one, which gives no options.
 * 2. Ask for a project whose platform package holds the executable.
 * 3. Ask for one whose platform package lacks it, and for one without
 *    TypeScript.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the real serverProcessOptions over package trees on the disk and asserts the directory it keeps and the environment it returns.
 * @evidence contracts/testing.md#independent-expectations The expected binary is the path the test wrote. Without one the expected environment is the very process.env object, so a copied environment or an added TTSC_TSGO_BINARY fails.
 * @evidence contracts/testing.md#distinguishing-cases The three projects differ by one file each: the executable, only its package manifest, and no package. An absent and an empty directory give no options.
 * @evidence contracts/testing.md#execution-ownership In-process unit over files of a temporary directory. The empty executable never runs, and no extension host or child process starts.
 */
export const test_vscode_server_process_options_name_only_a_compiler_that_exists =
  () => {
    const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
    const manifests = {
      "node_modules/typescript/package.json": '{"name":"typescript"}',
      [`node_modules/${platform}/package.json`]: JSON.stringify({
        name: platform,
      }),
    };
    const binary = `node_modules/${platform}/lib/${process.platform === "win32" ? "tsc.exe" : "tsc"}`;

    const failures = new TestFailureLedger();
    for (const directory of [undefined, ""])
      failures.row(`directory ${JSON.stringify(directory)}`, () =>
        assert.equal(serverProcessOptions(directory), undefined),
      );
    for (const [name, files] of [
      ["installed compiler", { ...manifests, [binary]: "" }],
      ["package without its executable", manifests],
      ["no TypeScript", { "package.json": "{}" }],
    ] satisfies [string, Record<string, string>][])
      failures.row(name, () => {
        const project = TestProject.physicalPath(
          TestProject.createProject(files),
        );
        const options = serverProcessOptions(project);
        assert.ok(options);
        assert.equal(path.normalize(options.cwd), path.normalize(project));
        if (!(binary in files)) {
          assert.equal(options.env, process.env);
          return;
        }
        const { TTSC_TSGO_BINARY: tsgo, ...inherited } = options.env;
        const { TTSC_TSGO_BINARY: _, ...own } = process.env;
        assert.equal(
          path.normalize(tsgo ?? ""),
          path.join(project, ...binary.split("/")),
        );
        assert.deepEqual(inherited, own);
      });
    failures.throwIfFailed("the server was given a wrong compiler");
  };
