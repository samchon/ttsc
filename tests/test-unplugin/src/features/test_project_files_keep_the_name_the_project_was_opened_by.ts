import assert from "node:assert/strict";
import path from "node:path";

import { nearestExistingDirectory } from "../../../../packages/unplugin/src/core/observer/nearestExistingDirectory";
import { projectSpelling } from "../../../../packages/unplugin/src/core/observer/projectSpelling";

/**
 * Verifies an input is heard under the project's own name exactly when it lies
 * in the project, and otherwise from the nearest directory that exists.
 *
 * Windows computes a relative path without case, also between two folders that
 * differ only in case. An input of the sibling would then be watched in the
 * wrong folder, and no event of its own would arrive.
 *
 * 1. Spell files below both names of a project, on Windows and on POSIX.
 * 2. Spell a file whose prefix differs in case, for folders that equate the two
 *    names and for folders that do not.
 * 3. Climb from an absent file to a directory, to a volume root, and to a root
 *    that does not answer, as an unplugged drive does.
 *
 * @evidence contracts/testing.md#behavioral-verification Both rules of the observer answer for literal paths and a listed set of directories.
 * @evidence contracts/testing.md#independent-expectations Each project name and each directory is written here, so the only valid answer follows from the text.
 * @evidence contracts/testing.md#distinguishing-cases One path with one differing prefix is inside or outside by the identity of the folders alone. A root that exists and one that does not both give no directory.
 * @evidence contracts/testing.md#execution-ownership One pure unit. The platform, the identity and the lookup are arguments, so every system judges both rules.
 */
export function test_project_files_keep_the_name_the_project_was_opened_by(): void {
  const exact = (file: string): string => file;
  const folded = (file: string): string => file.toLowerCase();
  const unasked = (): never => assert.fail("text alone proves this path");
  const windows = { physical: "D:\\real\\app", spelling: "C:\\work\\app" };
  const posix = { physical: "/real/app", spelling: "/work/app" };
  for (const [file, project, platform, identify, expected] of [
    ["C:\\work\\app\\a.ts", windows, "win32", unasked, "C:\\work\\app\\a.ts"],
    ["D:\\real\\app\\a.ts", windows, "win32", unasked, "C:\\work\\app\\a.ts"],
    ["C:\\work\\APP\\a.ts", windows, "win32", folded, "C:\\work\\app\\a.ts"],
    ["D:\\real\\APP\\a.ts", windows, "win32", folded, "C:\\work\\app\\a.ts"],
    ["C:\\work\\APP\\a.ts", windows, "win32", exact, undefined],
    ["C:\\work\\other\\a.ts", windows, "win32", unasked, undefined],
    ["E:\\work\\app\\a.ts", windows, "win32", unasked, undefined],
    ["/work/app/a.ts", posix, "linux", unasked, "/work/app/a.ts"],
    ["/real/app/a.ts", posix, "linux", unasked, "/work/app/a.ts"],
    ["/work/APP/a.ts", posix, "linux", unasked, undefined],
  ] as const)
    assert.equal(
      projectSpelling(file, project, identify, platform),
      expected,
      `${platform}: ${file}`,
    );

  const { root } = path.parse(process.cwd());
  const at = (...names: string[]): string => path.join(root, ...names);
  const climb = (file: string, existing: string[]) => {
    const asked: string[] = [];
    const found = nearestExistingDirectory(file, (location) => {
      asked.push(location);
      if (!existing.includes(location)) throw new Error("ENOENT");
      return { isDirectory: () => !location.endsWith(".ts") };
    });
    return { asked, found };
  };
  const file = at("project", "absent", "a.ts");
  assert.deepEqual(climb(file, [root, at("project")]), {
    asked: [file, at("project", "absent"), at("project")],
    found: at("project"),
  });
  assert.equal(
    climb(at("project", "a.ts"), [at("project", "a.ts"), at("project")]).found,
    at("project"),
    "a file is no directory to watch",
  );
  for (const existing of [[root], []])
    assert.deepEqual(
      climb(file, existing),
      {
        asked: [file, at("project", "absent"), at("project"), root],
        found: undefined,
      },
      "a whole volume is never watched",
    );
}
