import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a source record must be intact before its listing can replace a
 * walk. A missing directory row can hide an addition beneath unchanged files.
 *
 * 1. Record a nested tree and confirm a fresh store replays it without a walk.
 * 2. Change only the digest in a copy of the original record.
 * 3. Delete just the nested directory row and add a file inside that directory.
 * 4. Require fresh readings for both and a walk-free hit after repair.
 *
 * @evidence contracts/testing.md#behavioral-verification The source store records, reopens and repairs a real tree. The enumerator counts walks while using the production file selection.
 * @evidence contracts/testing.md#independent-expectations Uncached source digests supply the before and after readings. The authored digest differs from both.
 * @evidence contracts/testing.md#distinguishing-cases Replay must skip enumeration for an intact listing and walk for either shape-valid edit. Only the missing directory case changes the tree.
 * @evidence contracts/testing.md#execution-ownership Private source files and a cache on their device exercise the admitted listing path without starting a process.
 */
export function test_plugincontentidentities_refuses_incomplete_records(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "plugin/main.go": "package main\n",
      "plugin/sub/a.go": "package sub\n",
    }),
  );
  const source = path.join(root, "plugin");
  const device = fs.statSync(source, { bigint: true }).dev;
  const prove = (): [string, number] => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: {},
    });
    assert.ok(store);
    let walks = 0;
    const digest = PluginContentIdentities.sourceDirectory(
      { ...store, listings: new Set([device]) },
      source,
      (directory, visit) => {
        ++walks;
        return collectPluginSourceFiles(directory, visit);
      },
    );
    return [digest, walks];
  };
  nextFilesystemTick(root);
  const before = pluginSourceDigest(source);
  assert.deepEqual(prove(), [before, 1]);
  assert.deepEqual(prove(), [before, 0]);
  const directory = path.join(root, "cache", "identities");
  const entries = fs.readdirSync(directory).filter((f) => f.endsWith(".json"));
  assert.equal(entries.length, 1);
  const file = path.join(directory, entries[0]!);
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  const wrong = "0".repeat(64);
  assert.notEqual(before, wrong);
  fs.writeFileSync(file, JSON.stringify({ ...record, digest: wrong }));
  const modified = prove();

  const rows = record.listing.directories as [string, string][];
  assert.deepEqual(
    rows.map(([name]) => name),
    ["", "sub"],
  );
  rows.pop();
  fs.writeFileSync(file, JSON.stringify(record));
  fs.writeFileSync(path.join(source, "sub", "b.go"), "package sub\n");
  nextFilesystemTick(root);
  const after = pluginSourceDigest(source);
  assert.notEqual(after, before);
  assert.notEqual(after, wrong);
  assert.deepEqual(
    [modified, prove()],
    [
      [before, 1],
      [after, 1],
    ],
    "modified digest and incomplete directory listing must force fresh reads",
  );
  assert.deepEqual(prove(), [after, 0]);
}
