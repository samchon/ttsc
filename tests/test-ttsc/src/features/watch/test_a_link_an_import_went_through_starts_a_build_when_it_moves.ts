import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorUnresolvedImportWatch } from "../../internal/authorUnresolvedImportWatch";

/**
 * Verifies the watch of unresolved imports follows the links on the way to a
 * file, and waits where a link leads that names nothing yet
 * (samchon/ttsc#2906).
 *
 * 1. Answer with a file found behind two links. Remove the first, or point the
 *    second elsewhere or to nothing: each starts one build.
 * 2. Answer with a link that leads nowhere. Create the directory it names:
 *    nothing starts. Put a file into it: one build starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner takes authored answers and events over real links; its builds are observed.
 * @evidence contracts/testing.md#independent-expectations The case writes each link, so it knows which change moves the way to the file and which directory a dangling link names.
 * @evidence contracts/testing.md#distinguishing-cases A link that goes, one that moves and one that leads nowhere, at both places of the way. On the unrepaired code no link starts a build.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per row over a test-owned directory; no compiler or native watch starts.
 */
export async function test_a_link_an_import_went_through_starts_a_build_when_it_moves(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unresolved-links-"),
  );
  const at = (name: string): string => path.join(base, name);
  for (const name of ["directory", "stands"]) fs.mkdirSync(at(name));
  fs.writeFileSync(path.join(at("directory"), "package.json"), "{}");
  fs.writeFileSync(path.join(at("stands"), "index.js"), "");
  const lead = (link: string, to: string): void => {
    if (fs.lstatSync(at(link), { throwIfNoEntry: false }) !== undefined)
      fs.unlinkSync(at(link));
    if (to !== "")
      fs.symlinkSync(
        at(to),
        at(link),
        process.platform === "win32" ? "junction" : "dir",
      );
  };
  const ledger = new TestFailureLedger();
  for (const [name, link, to] of [
    ["the link itself", "first", ""],
    ["a link behind the link", "second", "directory"],
    ["a link that leads nowhere", "second", "nowhere"],
  ] as const)
    await ledger.rowAsync(name, async () => {
      lead("second", "stands");
      lead("first", "second");
      const linked = authorUnresolvedImportWatch();
      await linked.follow("a");
      await linked.answer(0, {
        kind: "found",
        path: path.join(at("first"), "index.js"),
      });
      assert.equal(linked.builds.length, 0);
      lead(link, to);
      await linked.tell(base, link);
      assert.deepEqual(linked.builds, [undefined]);
      linked.watch.close();
    });

  await ledger.rowAsync("a link that names nothing yet", async () => {
    lead("first", "later");
    const dangling = authorUnresolvedImportWatch();
    await dangling.follow("a");
    await dangling.answer(0, { kind: "directory", path: at("first") });
    fs.mkdirSync(at("later"));
    await dangling.tell(base, "later");
    assert.equal(dangling.builds.length, 0, "still empty");
    fs.writeFileSync(path.join(at("later"), "index.js"), "");
    await dangling.tell(at("later"), "index.js");
    assert.deepEqual(dangling.builds, [undefined]);
    dangling.watch.close();
  });
  ledger.throwIfFailed("a link on the way to an import was not followed");
}
