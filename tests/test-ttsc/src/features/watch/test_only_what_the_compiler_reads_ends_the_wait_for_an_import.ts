import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorUnresolvedImportWatch } from "../../internal/authorUnresolvedImportWatch";

/**
 * Verifies the wait for an unresolved import ends with a file the compiler can
 * read, and names that file only where it stands alone.
 *
 * 1. Answer with places that exist by now: one file is named, a directory or
 *    several files are not, since no single file stands for them.
 * 2. Answer with a directory that holds only an empty one: nothing starts, and
 *    both are waited in. Add a file the compiler does not read, two nested
 *    directories, and a script in the inner one: only the script starts a
 *    build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner takes authored answers and events over real files; its builds and watches are observed.
 * @evidence contracts/testing.md#independent-expectations What stands in each place is written by the case, and the compiler reads scripts and manifests but no text file.
 * @evidence contracts/testing.md#distinguishing-cases One file, one directory and two files; an empty, a nested and a filled directory. On the unrepaired code an empty directory starts a build.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per row over a test-owned directory; no compiler or native watch starts.
 */
export async function test_only_what_the_compiler_reads_ends_the_wait_for_an_import(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unresolved-places-"),
  );
  const at = (name: string): string => path.join(base, name);
  for (const name of ["one.ts", "two.ts"]) fs.writeFileSync(at(name), "");
  fs.mkdirSync(at("directory"));
  fs.writeFileSync(path.join(at("directory"), "package.json"), "{}");
  const file = (name: string): UnresolvedImportPlace => ({
    kind: "file",
    path: at(name),
  });
  const ledger = new TestFailureLedger();
  for (const [name, places, build] of [
    ["one file", [file("one.ts")], at("one.ts")],
    ["a directory", [{ kind: "directory", path: at("directory") }], undefined],
    ["two files", [file("one.ts"), file("two.ts")], undefined],
  ] as [string, UnresolvedImportPlace[], string | undefined][])
    await ledger.rowAsync(name, async () => {
      const appearing = authorUnresolvedImportWatch();
      await appearing.follow("a");
      await appearing.answer(0, ...places);
      assert.deepEqual(appearing.builds, [build]);
      appearing.watch.close();
    });

  await ledger.rowAsync("an empty directory that fills", async () => {
    const empty = at("empty");
    fs.mkdirSync(path.join(empty, "deep"), { recursive: true });
    const filling = authorUnresolvedImportWatch();
    await filling.follow("a");
    await filling.answer(0, { kind: "directory", path: empty });
    assert.equal(filling.builds.length, 0, "it resolves nothing");
    assert.equal(filling.watched(), 2, "both directories are waited in");
    fs.writeFileSync(path.join(empty, "deep", "notes.txt"), "");
    await filling.tell(path.join(empty, "deep"), "notes.txt");
    assert.equal(filling.builds.length, 0, "the compiler reads no such file");
    const deeper = path.join(empty, "new", "deeper");
    fs.mkdirSync(deeper, { recursive: true });
    await filling.tell(empty, "new");
    assert.equal(filling.builds.length, 0);
    assert.equal(filling.watched(), 4, "what it gains is waited in too");
    fs.writeFileSync(path.join(deeper, "index.js"), "");
    await filling.tell(deeper, "index.js");
    assert.deepEqual(filling.builds, [undefined], "one build");
    filling.watch.close();
  });
  ledger.throwIfFailed("the wait for an import ended wrongly");
}
