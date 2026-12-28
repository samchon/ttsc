import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a file of the compiler's library is read for the first project of a
 * store alone, whatever name another one reaches it by.
 *
 * Every project reads the same hundred library files, and each one hashed them
 * again (samchon/ttsc#2205).
 *
 * 1. Capture two projects that select different files of one library, twice.
 * 2. Edit a library file, and require it read again.
 * 3. Capture a library file by its own name and through a link in a session that
 *    does not end whole, and one of a neighbor directory, which is no library.
 * 4. Edit a library file between its two names in one session, and require both
 *    texts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session captures real files under independently opened stores, and its codec records each text it is handed.
 * @evidence contracts/testing.md#independent-expectations Every file holds a text of its own, so the recorded texts name the files read. Hashes are Node's SHA-256 of the authored text.
 * @evidence contracts/testing.md#distinguishing-cases A common and an own library file, a first and a later project, a whole and a partial session, a changed file, a link and a neighbor directory differ.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process.
 */
export function test_a_library_file_is_read_for_one_project_alone(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-library-rows-"),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  const texts: Record<string, string> = {};
  const write = (name: string, text = `// ${name}`): void => {
    texts[name] = text;
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
    // A row is kept only for a file that is older than the store's clock.
    assert.ok(PluginContentIdentities.settle(file(name), root));
  };
  /** The texts a session of `project` reads for `names`. */
  const capture = (
    project: string,
    names: readonly string[],
    before: (name: string) => void = () => {},
    whole = true,
  ): string[] => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: file("cache"),
      env: {},
    });
    assert.ok(store);
    const read: string[] = [];
    const session = RuntimeInputContents.open(
      file(`${project}.json`),
      store,
      {
        name: "counted",
        digest: (bytes) => {
          read.push(bytes.toString());
          return crypto.createHash("sha256").update(bytes).digest("hex");
        },
      },
      false,
      file("lib"),
    );
    for (const name of names) {
      before(name);
      const physical = name.replace(/^linked\//, "lib/");
      assert.deepEqual(session.observe([file(name)]), [
        [
          file(name),
          file(physical),
          crypto.createHash("sha256").update(texts[physical]!).digest("hex"),
        ],
      ]);
    }
    if (whole) session.close(true);
    else session.close();
    return read;
  };
  for (const name of [
    "a.ts",
    "b.ts",
    "lib/es5.d.ts",
    "lib/dom.d.ts",
    "library/other.d.ts",
  ])
    write(name);

  // 1.
  const first = ["a.ts", "lib/es5.d.ts"];
  const second = ["b.ts", "lib/es5.d.ts", "lib/dom.d.ts"];
  assert.deepEqual(capture("first", first), ["// a.ts", "// lib/es5.d.ts"]);
  assert.deepEqual(
    capture("second", second),
    ["// b.ts", "// lib/dom.d.ts"],
    "another project reads only what no project has read",
  );
  assert.deepEqual(capture("first", first), []);
  assert.deepEqual(
    capture("second", second),
    [],
    "a whole session of one project keeps the library rows of another",
  );

  // 2.
  write("lib/es5.d.ts", "// edited");
  assert.deepEqual(capture("second", second), ["// edited"]);

  // 3.
  fs.symlinkSync(file("lib"), file("linked"), "junction");
  write("lib/one.d.ts");
  assert.deepEqual(
    capture("first", ["lib/one.d.ts", "linked/one.d.ts"], undefined, false),
    ["// lib/one.d.ts"],
  );
  assert.deepEqual(
    capture("second", ["linked/one.d.ts"]),
    [],
    "a partial session records its library rows too",
  );
  for (const project of ["first", "second"])
    assert.deepEqual(
      capture(project, ["library/other.d.ts"]),
      ["// library/other.d.ts"],
      `${project}: a neighbor directory is no library`,
    );

  // 4.
  write("lib/new.d.ts", "before");
  assert.deepEqual(
    capture("first", ["lib/new.d.ts", "linked/new.d.ts"], (name) => {
      if (name.startsWith("linked/")) write("lib/new.d.ts", "after");
    }),
    ["before", "after"],
  );
}
