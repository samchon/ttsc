import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { FixtureFiles } from "../../../internal/FixtureFiles";

/**
 * Verifies that a ttsx program reads a file link at the root of its project.
 *
 * An earlier ttsx mirrored the project root into a private layout, and a file
 * link there ended the run on Windows (#306). A run stays in the project's own
 * directory now, so the program must find the link itself, whose target lies
 * outside the project.
 *
 * 1. Create a CJS ttsx project whose root contains a symlink to a file outside the
 *    project.
 * 2. Run ttsx against an entry that reads the link from its working directory.
 * 3. Assert the zero status and the text of the target.
 *
 * @evidence contracts/testing.md#behavioral-verification The program prints what it reads through the link, so a run in a copy without the link, or with a broken one, fails.
 * @evidence contracts/testing.md#independent-expectations The case writes the text to the target only, and lstat proves that the project's entry is a link.
 * @evidence contracts/testing.md#distinguishing-cases A file target contrasts with the directory link of the junction case.
 * Unavailable host capabilities return false so the runner reports SKIPPED without claiming this case executed its behavioral assertions.
 *
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns one real link/launcher request; native setup denial returns before the request and is a host limitation.
 * @evidence contracts/e2e.md#necessary-boundary Only a real child process has the working directory from which the link is read. The units run a program in a thread, which keeps the directory of the test process.
 * @evidence contracts/e2e.md#shared-execution One project, external file and launch cover the link without per-assertion preparation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Immutable tracked target/root survive synchronous completion. The setup-only catch distinguishes native fixture denial from a product failure.
 * @evidence contracts/e2e.md#preserved-coverage The original link, zero status and exact output remain on capable hosts. Incapable hosts cannot execute this boundary.
 */
export function test_ttsx_virtual_layout_mirrors_a_file_symlink_project_entry():
  | void
  | false {
  const root = TestProject.createProject(
    FixtureFiles.read(
      "ttsc/ttsx_virtual_layout_mirrors_a_file_symlink_project_entry/inputs-1",
    ),
  );
  const linkedFile = path.join(
    TestProject.tmpdir("ttsx-linked-file-"),
    "linked.txt",
  );
  fs.writeFileSync(linkedFile, "file-symlink-ok", "utf8");
  const entry = path.join(root, "linked.txt");
  try {
    fs.symlinkSync(linkedFile, entry, "file");
  } catch {
    // A file link needs a privilege on Windows. Without it there is no link to
    // read.
    return false;
  }
  assert.equal(fs.lstatSync(entry).isSymbolicLink(), true);

  const result = TestProject.spawn(
    TestProject.TTSX_BIN,
    ["--cwd", root, "src/main.ts"],
    { cwd: root },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "file-symlink-ok");
}
