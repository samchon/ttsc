import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies clean removes the records, signals and stored compiles of a project,
 * and nothing else from the store all projects of the user share
 * (samchon/ttsc#2688).
 *
 * A restarted dev server adopts the stored compile. When that compile read a
 * file it did not report, the server showed the same stale output after a clean
 * as before it.
 *
 * 1. Seed the store with two compiles of the project under different options,
 *    those of a project whose path begins with the same text, and the files of
 *    live processes.
 * 2. Clean the project through each spelling of its root, and assert every
 *    remaining file.
 * 3. Clean with a store that is missing, linked elsewhere, a file, and unnamed.
 *
 * @evidence contracts/testing.md#behavioral-verification The operation behind the command and the API runs over real directories, and every surviving file is asserted.
 * @evidence contracts/testing.md#independent-expectations The rows state the owner of each file, from which its fate follows.
 * @evidence contracts/testing.md#distinguishing-cases Two compiles of the project contrast with a neighbor's and with a lock, an unfinished write, a use marker and a payload, some of which begin with the project's own prefix.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The user's directory is a parameter, so the store of the machine is not touched.
 */
export function test_clean_removes_what_bundler_sessions_kept_for_the_project(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-clean-state-"),
  );
  const project = path.join(root, "app");
  const neighbor = path.join(root, "app-two");
  const link = path.join(root, "link");
  for (const directory of [project, neighbor])
    TestProject.writeFiles(directory, { "package.json": '{"private":true}' });
  fs.symlinkSync(project, link, "junction");
  assert.equal(
    unpluginState.compilePrefix(link),
    unpluginState.compilePrefix(project),
    "a link names the same project",
  );
  const upper = path.join(root, "APP");
  const spellings = [project, link, ...(fs.existsSync(upper) ? [upper] : [])];

  const user = path.join(root, "user");
  const own = unpluginState.compilePrefix(project);
  const other = unpluginState.compilePrefix(neighbor);
  const [one, two] = ["1", "2"].map((digit) => digit.repeat(32));
  const removed = [
    `${own}${one}-${one}.json`,
    `${own}${one}-${two}.json`,
    `${own}${two}-${one}.json`,
  ];
  const kept = [
    `${other}${one}-${one}.json`,
    `${one}-${one}.json`,
    `${own}${one}-${one}.lock/owner`,
    `${own}${one}-${one}.json.owner.uuid.tmp`,
    `uses/${own}${one}-${one}.owner`,
    `payloads/${one}`,
  ];
  const records = "node_modules/.cache/ttsc/unplugin/records";
  const clean = (
    projectRoot: string,
    userDirectory: (projectRoot: string) => string = () => user,
  ): string[] =>
    cleanCompilerCaches({
      cacheDir: undefined,
      env: {},
      projectRoot,
      userDirectory,
    }).removed;
  const present = (files: readonly string[]): string[] =>
    files.filter((file) => fs.existsSync(path.join(user, "shared", file)));

  assert.deepEqual(clean(project), [], "no session has run");
  for (const spelling of spellings) {
    TestProject.writeFiles(
      path.join(user, "shared"),
      Object.fromEntries([...removed, ...kept].map((file) => [file, "{}"])),
    );
    const fallbacks = [spelling, neighbor].map((directory) =>
      unpluginState.fallbackHostDirectory(user, directory),
    ) as [string, string];
    for (const directory of [
      ...fallbacks.map((fallback) => path.join(fallback, "records")),
      path.join(project, records),
      path.join(neighbor, records),
    ])
      TestProject.writeFiles(directory, {
        "tsconfig.json": "{}",
        "tsconfig.signal": "text",
      });
    const count = clean(spelling).length;
    assert.equal(count, removed.length + 2, spelling);
    assert.deepEqual(present([...removed, ...kept]), kept, spelling);
    assert.deepEqual(
      fallbacks.map((fallback) => fs.existsSync(fallback)),
      [false, true],
      spelling,
    );
    assert.deepEqual(
      [project, neighbor].map((directory) =>
        fs.existsSync(path.join(directory, records)),
      ),
      [false, true],
      spelling,
    );
  }

  // Without a readable store of the user's own, only the project is cleaned.
  TestProject.writeFiles(path.join(user, "shared"), { [removed[0]!]: "{}" });
  const linked = path.join(root, "linked");
  fs.symlinkSync(user, linked, "junction");
  TestProject.writeFiles(root, { "occupied/shared": "a file, no store" });
  for (const userDirectory of [
    () => path.join(root, "absent"),
    () => path.join(root, "occupied"),
    () => linked,
    () => {
      throw new Error("no temporary directory");
    },
  ]) {
    TestProject.writeFiles(path.join(project, records), {
      "tsconfig.json": "{}",
    });
    assert.deepEqual(clean(project, userDirectory), [
      path.dirname(path.join(project, records)),
    ]);
    assert.deepEqual(present(removed), [removed[0]]);
  }
}
