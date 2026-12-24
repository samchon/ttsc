import assert from "node:assert/strict";

import { watchProjectRecords } from "../../../../../packages/unplugin/src/core/webpack/watchProjectRecords";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a webpack or Rspack session hears the record directories under each
 * form of `watchOptions.ignored`, and ignores every other path as before.
 *
 * The signals live below `node_modules`. A session that ignores them serves a
 * module compiled against a type that has changed (samchon/ttsc#2810).
 *
 * 1. Give each form, by directory and by file name, and assert which paths are
 *    still ignored.
 * 2. Give forms that ignore nothing, and a list the bundler refuses, and assert
 *    the options stay the same object.
 * 3. Admit the directories twice, and before a session exists.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls watchProjectRecords on plain sessions and asks the resulting `ignored` about paths, as Watchpack does.
 * @evidence contracts/testing.md#independent-expectations Each path's verdict is written from the meaning of the pattern in Watchpack's documentation.
 * @evidence contracts/testing.md#distinguishing-cases Every accepted form, anchored and stateful patterns, globs with groups and inner stars, both separators, neighbors of the directories, and names with pattern characters.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over strings; no file, watcher or host is opened.
 */
export function test_webpack_watch_sessions_hear_the_record_directories(): void {
  const directories = [
    "/app (1)/node_modules/.cache/ttsc/unplugin/records",
    "D:\\tmp+x\\node_modules\\records",
  ];
  const signals = [
    `${directories[0]}/a.signal`,
    `${directories[1]}\\a.signal`,
    "D:/tmp+x/node_modules/records/a.b.signal",
  ];
  const library = "/app (1)/node_modules/typia/index.d.ts";
  const git = "/app (1)/.git/HEAD";
  const source = "/app (1)/src/a.ts";
  const neighbor = `${directories[0]}-old/a.signal`;
  const assertForm = (
    ignored: unknown,
    kept: readonly string[],
    heard: readonly string[],
  ): void => {
    const options = { ignored, poll: 100 };
    const session = { watchOptions: options };
    watchProjectRecords(session, directories);
    const label = String(ignored);
    const { ignored: next, ...others } = session.watchOptions;
    assert.deepEqual(others, { poll: 100 }, "the other options stay");
    assert.equal(options.ignored, ignored, "the caller's object stays");
    const ignores = (file: string): boolean =>
      typeof next === "function"
        ? (next as (file: string) => boolean)(file)
        : (next as RegExp).test(file.replaceAll("\\", "/"));
    for (const file of signals)
      assert.equal(ignores(file), false, `${label} hears ${file}`);
    for (const file of heard)
      assert.equal(ignores(file), false, `${label} still hears ${file}`);
    for (const file of kept)
      assert.equal(ignores(file), true, `${label} still ignores ${file}`);

    const admitted = session.watchOptions;
    watchProjectRecords(session, directories);
    assert.equal(session.watchOptions, admitted, `${label}, admitted once`);
  };

  const ledger = new TestFailureLedger();
  const stateful = /node_modules/g;
  stateful.lastIndex = 90;
  for (const [ignored, kept, heard] of [
    // The default of Rspack.
    [/[\\/](?:\.git|node_modules)[\\/]/, [library, git, neighbor], [source]],
    // The pattern of Next.js.
    [
      /^((?:[^/]*(?:\/|$))*)(\.(git|next)|node_modules)(\/((?:[^/]*(?:\/|$))*)(?:$|\/))?/,
      [library, git, neighbor],
      [source],
    ],
    [stateful, [library, neighbor], [git, source]],
    [/NODE_modules/i, [library, neighbor], [git, source]],
    // A sticky pattern matches at the start of a path and nowhere else.
    [
      /\/app \(1\)\/node_modules/y,
      [library, neighbor],
      [git, source, `/x${library}`],
    ],
    ["**/node_modules", [library, neighbor], [git, source]],
    ["**/node_modules/**", [library, neighbor], [git, source]],
    [
      ["**/.{git,cache}/**", "**/node_modules/r?cords/**", "/app*/src/*.ts"],
      [git, source, neighbor],
      [library, "/app (1)/src/deep/a.ts"],
    ],
    [
      ["**/**/.cache", "D:/**"],
      [neighbor, "D:/b.ts"],
      [library, source],
    ],
    [
      (file: string) => file.includes("node_modules"),
      [library, neighbor],
      [git, source],
    ],
    // Forms that look at the name alone (samchon/ttsc#2859).
    ["**/*.signal", [neighbor], [library, git, source]],
    [/\.signal$/, [neighbor], [library, git, source]],
    [/[0-9a-z]\.signal$|HEAD/, [git, neighbor], [library, source]],
    [
      (file: string) => file.endsWith(".signal"),
      [neighbor],
      [library, git, source],
    ],
    ["**/dist/**", ["/app (1)/dist/a.js"], [library, git, source]],
  ] as const)
    ledger.row(String(ignored), () => assertForm(ignored, kept, heard));
  ledger.throwIfFailed("a session hears other paths");

  for (const ignored of [undefined, "", [], ["**/node_modules", /x/]]) {
    const options = { ignored };
    const session = { watchOptions: options };
    watchProjectRecords(session, directories);
    assert.equal(session.watchOptions, options, String(ignored));
  }
  const closed = {};
  watchProjectRecords(closed, directories);
  watchProjectRecords(undefined, directories);
  assert.deepEqual(closed, {});
}
