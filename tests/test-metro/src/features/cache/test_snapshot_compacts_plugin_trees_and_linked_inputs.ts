import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";

/**
 * Verifies Metro persists the kind and spelling of native worker inputs.
 *
 * Remembering a plugin tree as a plain directory or a linked declaration as its
 * former target loses the invalidation input after the next config load.
 *
 * 1. Author a Go source tree and a linked external declaration.
 * 2. Show pruned and selected source edits have distinct effects on the proof.
 * 3. Record both through the real recorder and check the compacted snapshot.
 *
 * @evidence contracts/testing.md#behavioral-verification The production plugin source-state owner reads real files with a supplied build environment digest. The production Metro recorder and compactor consume the resulting tree observation and lexical path.
 * @evidence contracts/testing.md#independent-expectations The authored plugin contains one selected source and one file in pruned node_modules. The expected persisted paths are the authored tree and lexical link, independent of the snapshot writer.
 * @evidence contracts/testing.md#distinguishing-cases Selected edits move the tree digest and pruned edits do not. The tree is both a file entry and a tree entry; the link is only a file entry and remains distinct from its physical target.
 * @evidence contracts/testing.md#execution-ownership The Metro unit runner discovers the test by filename. A prepared fixed environment replaces Go environment discovery. The file operations exercise native junction or symlink spelling without native builds or Metro startup.
 */
export function test_snapshot_compacts_plugin_trees_and_linked_inputs(): void {
  const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-metro-tree-"));
  const root = path.join(base, "project");
  const external = path.join(base, "external");
  const plugin = path.join(base, "plugin");
  const selected = path.join(plugin, "main.go");
  const link = path.join(root, "linked");
  const linked = path.join(link, "types.d.ts");
  const target = path.join(external, "types.d.ts");
  fs.mkdirSync(root);
  fs.mkdirSync(external);
  fs.mkdirSync(plugin);
  fs.writeFileSync(path.join(root, "tsconfig.json"), '{"files":["app.ts"]}');
  fs.writeFileSync(path.join(root, "app.ts"), "export const value = 1;\n");
  fs.writeFileSync(target, "declare const dependency: number;\n");
  fs.writeFileSync(selected, "package main\n");
  const sourceState = () =>
    pluginSourceState(plugin, { environment: "fixture" });
  const original = sourceState();
  fs.mkdirSync(path.join(plugin, "node_modules"));
  fs.writeFileSync(
    path.join(plugin, "node_modules", "ignored.go"),
    "package ignored\n",
  );
  assert.equal(sourceState(), original);
  fs.appendFileSync(selected, "// selected source change\n");
  const edited = sourceState();
  assert.notEqual(edited, original);

  fs.symlinkSync(
    external,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    assert.equal(fs.realpathSync.native(linked), target);
    assert.notEqual(linked, target);
    prepareSnapshot(root);
    const project = resolveProjectView({ projectRoot: root });
    const worker = createSnapshotRecorder();
    worker.recordMany({
      project,
      inputs: [
        { file: linked },
        {
          file: plugin,
          evidence: {
            identity: plugin,
            missing: false,
            state: { codec: "tree", digest: edited },
          },
        },
      ],
    });
    const pending = readSnapshotState(root);
    assert.ok(pending);
    assert.deepEqual(pending.files, [linked, plugin].sort());
    assert.deepEqual(pending.trees, [plugin]);
    prepareSnapshot(root);
    const compacted = readSnapshotState(root);
    assert.ok(compacted);
    assert.deepEqual(compacted.files, [linked, plugin].sort());
    assert.deepEqual(compacted.trees, [plugin]);
    assert.equal(compacted.id, pending.id);
  } finally {
    fs.unlinkSync(link);
  }
}
