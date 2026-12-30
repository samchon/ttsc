import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredLauncherProject } from "../../internal/AuthoredLauncherProject";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies ttsx starts no program while an error lies in what it could load
 * first: the entry, its project, a workspace package or the config.
 *
 * A program that starts and fails at its first import has already run code, and
 * the user reads an error of Node instead of the one of the compiler.
 *
 * 1. Put an error in a workspace package that the entry imports.
 * 2. Run an entry outside `include`, with the error in it and with the error in
 *    the project beside it.
 * 3. Cut the config off.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launcher checks real files through an authored compiler, and the programs that it starts are recorded.
 * @evidence contracts/testing.md#independent-expectations Each row holds one error, and its message names the file and the position of that error.
 * @evidence contracts/testing.md#distinguishing-cases The four errors lie in different places, and all else of the project is right.
 * @evidence contracts/testing.md#execution-ownership Every row owns a temporary project and starts no process.
 */
export async function test_the_entry_check_covers_what_a_program_could_load_first(): Promise<void> {
  const ledger = new TestFailureLedger();
  const wrong = 'export const main: number = "text";\n';
  for (const [name, entry, files, message] of [
    [
      "a workspace package",
      "src/main.ts",
      { "src/main.ts": 'import { lib } from "lib";\n' },
      /packages\/lib\/index\.ts\(1,14\): error TS2322/,
    ],
    [
      "an entry outside include",
      "tools/entry.ts",
      { "tools/entry.ts": wrong },
      /entry check failed .*\n.*tools\/entry\.ts\(1,14\): error TS2322/,
    ],
    [
      "the project beside such an entry",
      "tools/entry.ts",
      { "src/main.ts": wrong, "tools/entry.ts": "export const tool = 1;\n" },
      /src\/main\.ts\(1,14\): error TS2322/,
    ],
    [
      "the config",
      "src/main.ts",
      { "tsconfig.json": '{"include":["src"]' },
      /tsconfig\.json/,
    ],
  ] as [string, string, Record<string, string>, RegExp][])
    await ledger.rowAsync(name, async () => {
      const project = new AuthoredLauncherProject();
      project.write("packages/lib/package.json", {
        name: "lib",
        types: "./index.ts",
      });
      project.write(
        "packages/lib/index.ts",
        'export const lib: number = "text";\n',
      );
      fs.symlinkSync(
        project.at("packages/lib"),
        project.at("node_modules/lib"),
        "junction",
      );
      for (const [file, text] of Object.entries(files))
        project.write(file, text);
      const system = new AuthoredLauncherSystem();
      const { code } = await project.run(system, [...project.options, entry]);
      assert.equal(code, 2);
      assert.deepEqual(system.programs, []);
      assert.match(system.printed.stderr, message);
    });
  ledger.throwIfFailed("errors before the first import");
}
