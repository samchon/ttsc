import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { farmRecordToolDirectories } from "../../../../../packages/unplugin/src/core/farm/farmRecordToolDirectories";
import { TestProject } from "../../../../utils/src/TestProject";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";

/**
 * Verifies where Farm keeps its project records: private storage on the root's
 * drive first, else the root's own `.ttsc`.
 *
 * Farm relates every watch file to its root and refuses one on another Windows
 * drive or below any `node_modules`. With TEMP on another drive, the only
 * private storage left was below the installation, so no record location
 * remained and Farm watch failed on its first transform. A test cannot move the
 * real TEMP to another drive, so the system temporary directories are made
 * operation project roots, leaving only the installation directory that Farm
 * refuses, as a project that contains them presents.
 *
 * 1. With a usable TEMP, list the private storage first and `.ttsc` second.
 * 2. With only the installation directory, list `.ttsc` alone, create it as
 *    ordinary directories that ignore themselves in git, and list it again once
 *    it exists.
 * 3. Refuse a `.ttsc` that is a file, and a `records` that is a link, without
 *    writing through the link.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production farmRecordToolDirectories and prepareProjectRecordDirectory on owned roots, inside the SDK's project-root scope where no system directory qualifies, and asserts the listed locations, the created directories and the refusals.
 * @evidence contracts/testing.md#independent-expectations Farm's watch constraints, the documented `<root>/.ttsc/records` layout and the fixture's own files and links define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases Both locations, only `.ttsc` before and after it exists, a file at `.ttsc` and a link at `records`. The persistent-cache decision is owned by test_farm_turns_its_persistent_cache_off_without_records.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree and removes its link before cleanup.
 */
export function test_farm_records_fall_back_to_the_root_ttsc(): void {
  const usable = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unplugin-farm-both-"),
  );
  const listed = [...farmRecordToolDirectories(usable)];
  assert.deepEqual(
    listed.map(({ privateStorage }) => privateStorage),
    [true, false],
  );
  assert.equal(listed[1]!.directory, path.join(usable, ".ttsc"));
  assert.equal(fs.existsSync(path.join(usable, ".ttsc")), false);

  const links: string[] = [];
  try {
    const local = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-unplugin-farm-local-"),
    );
    fs.mkdirSync(path.join(local, "node_modules"));
    const ttsc = path.join(local, ".ttsc");
    assert.deepEqual(
      withoutSystemTemp(() => [...farmRecordToolDirectories(local)]),
      [{ directory: ttsc, privateStorage: false }],
    );
    const records = path.join(ttsc, PROJECT_RECORD_DIRECTORY);
    assert.equal(prepareProjectRecordDirectory(records), records);
    assert.equal(fs.lstatSync(ttsc).isDirectory(), true);
    assert.equal(fs.lstatSync(records).isDirectory(), true);
    // The `.ttsc` this call created ignores itself in git.
    assert.equal(fs.readFileSync(path.join(ttsc, ".gitignore"), "utf8"), "*\n");
    assert.deepEqual(
      withoutSystemTemp(() => [...farmRecordToolDirectories(local)]),
      [{ directory: ttsc, privateStorage: false }],
    );

    const blocked = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-unplugin-farm-blocked-"),
    );
    fs.mkdirSync(path.join(blocked, "node_modules"));
    fs.writeFileSync(path.join(blocked, ".ttsc"), "");
    assert.deepEqual(
      withoutSystemTemp(() => [...farmRecordToolDirectories(blocked)]),
      [],
    );

    const linked = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-unplugin-farm-linked-"),
    );
    const target = path.join(linked, "target");
    fs.mkdirSync(path.join(linked, "node_modules"));
    fs.mkdirSync(path.join(linked, ".ttsc"));
    fs.mkdirSync(target);
    const link = path.join(linked, ".ttsc", PROJECT_RECORD_DIRECTORY);
    fs.symlinkSync(target, link, "junction");
    links.push(link);
    assert.deepEqual(
      withoutSystemTemp(() => [...farmRecordToolDirectories(linked)]),
      [],
    );
    assert.throws(
      () => prepareProjectRecordDirectory(link),
      /unsafe project record directory/,
    );
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    for (const link of links) {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
  }
}
