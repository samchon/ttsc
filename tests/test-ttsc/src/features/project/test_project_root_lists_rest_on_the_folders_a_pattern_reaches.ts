import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { ProjectRootFiles } from "../../../../../packages/ttsc/src/compiler/internal/project/ProjectRootFiles";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies that a stored root list rests on the folders its patterns reach, and
 * on no other one.
 *
 * `src/*.ts` selects files of `src` alone. Its list still rested on every
 * folder below `src`, so each run listed them all, and a new file there started
 * the compiler again (samchon/ttsc#4049).
 *
 * 1. Keep the list of `src/*.ts` and ask again: one folder is listed. Add a
 *    recursive pattern from the same folder, or from the one above: the folders
 *    below `src` are listed as well.
 * 2. Add a file below a folder of `src`, and a folder to `src`: the list of
 *    `src/*.ts` stays and no compiler starts. Beside a recursive pattern each
 *    of them asks the compiler again.
 * 3. Add a file to `src`: the compiler is asked once more, and the new list has
 *    the file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production expansion and its record store run over real folders. The engine counts the listings.
 * @evidence contracts/testing.md#independent-expectations The authored tree has two folders below `src`, so every count follows from the pattern by hand. The commands to the compiler are counted where it is answered.
 * @evidence contracts/testing.md#distinguishing-cases The same two additions keep the list of the pattern without a folder and drop the one beside a recursive pattern. An addition to `src` itself drops both.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder with a project for each row, and no process starts.
 */
export async function test_project_root_lists_rest_on_the_folders_a_pattern_reaches(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-root-reach-"));
  new AuthoredCompiler(root);
  const cacheDir = path.join(root, "node_modules", ".cache", "ttsc");
  const failures = new TestFailureLedger();
  let count = 0;

  /** A project whose list is stored, and what asks for it as a later run. */
  const project = (include: string[]) => {
    const directory = path.join(root, `case-${count++}`);
    const write = (files: Record<string, string>): void =>
      TestProject.writeFiles(directory, files);
    write({
      "src/main.ts": "export {};\n",
      "src/sub/deep.ts": "export {};\n",
      "src/sub/inner/leaf.ts": "export {};\n",
      "tsconfig.json": JSON.stringify({ include }),
    });
    const ask = (): { asked: number; files: string[] } => {
      let asked = 0;
      const { complete, files } = answerCommands(
        () => {
          ++asked;
          // Every recursive pattern of this case selects `.tsx`, and there is
          // none, so the files of `src` are the whole list.
          const names = fs
            .readdirSync(path.join(directory, "src"))
            .filter((name) => name.endsWith(".ts"));
          return {
            stdout: JSON.stringify({
              files: names.map((name) => `./src/${name}`),
            }),
          };
        },
        () =>
          ProjectRootFiles.expand(
            path.join(directory, "tsconfig.json"),
            undefined,
            {},
            PluginContentIdentities.open({
              projectRoot: root,
              cacheDir,
              env: {},
            }),
          ),
      );
      assert.equal(complete, true);
      return {
        asked,
        files: [...files].map((file) => path.basename(file)).sort(),
      };
    };
    assert.deepEqual(ask(), { asked: 1, files: ["main.ts"] });
    return { ask, write };
  };

  const flat = ["src/*.ts"];
  const beside = ["src/*.ts", "src/**/*.tsx"];
  for (const [name, include, folders] of [
    ["the folders of src/*.ts alone", flat, 1],
    ["the folders beside a recursive pattern", beside, 3],
    ["the folders of the recursive pattern first", [...beside].reverse(), 3],
    // The project folder and the three of `src`, and `src` for its own base.
    ["the folders below a recursive one", ["src/*.ts", "**/*.tsx"], 5],
  ] as const)
    await failures.rowAsync(name, async () => {
      const { ask } = project([...include]);
      const listed = await countCalls(
        "/listCompilerEntries.ts",
        "listCompilerEntries",
        () => assert.deepEqual(ask(), { asked: 0, files: ["main.ts"] }),
      );
      assert.equal(listed, folders);
    });

  for (const [name, file] of [
    ["a new file below a folder", "src/sub/added.ts"],
    ["a new folder", "src/late/added.ts"],
  ] as const) {
    failures.row(`${name} of src/*.ts`, () => {
      const { ask, write } = project(flat);
      write({ [file]: "export {};\n" });
      assert.deepEqual(ask(), { asked: 0, files: ["main.ts"] });
    });
    failures.row(`${name} beside a recursive pattern`, () => {
      const { ask, write } = project(beside);
      write({ [file]: "export {};\n" });
      assert.equal(ask().asked, 1);
      assert.equal(ask().asked, 0);
    });
  }
  for (const [name, include] of [
    ["a new file in src", flat],
    ["a new file in src beside a recursive pattern", beside],
  ] as const)
    failures.row(name, () => {
      const { ask, write } = project(include);
      write({ "src/added.ts": "export {};\n" });
      const files = ["added.ts", "main.ts"];
      assert.deepEqual(ask(), { asked: 1, files });
      assert.deepEqual(ask(), { asked: 0, files });
    });
  failures.throwIfFailed("a root list rests on other folders than its own");
}
