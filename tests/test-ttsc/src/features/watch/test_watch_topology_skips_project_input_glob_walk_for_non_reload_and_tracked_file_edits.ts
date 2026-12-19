import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { projectInputTopologyMayAffect } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputTopologyMayAffect";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies project-input fast paths skip unrelated deep source edits and avoid
 * redundant glob directory walks while keeping every fallback transition sound
 * (samchon/ttsc#2113).
 *
 * A reload directory observes only its own immediate entries, so editing a
 * nested source file beneath an existing reload directory must not trigger a
 * project-input rescan. Editing an already-tracked regular glob file in place
 * or by atomic replacement must still detect same-size/same-tick and content
 * changes, while creation, deletion, directory appearance and symlink
 * retargeting fall back to the full glob scan.
 *
 * 1. Assert `projectInputTopologyMayAffect` rejects nested files beneath an
 *    existing reload directory while admitting the directory itself, immediate
 *    entries and descendants of an absent reload directory.
 * 2. Edit a nested source file beneath an existing reload directory and assert the
 *    project-input lane emits nothing while compiler membership does not
 *    trigger project-input handoff.
 * 3. Exercise in-place same-size/same-tick edit and atomic rename replacement on
 *    an existing glob-matched regular file and require exact project
 *    notifications.
 * 4. Exercise create, delete, new directory, a deletion concurrent with another
 *    member's edit and symlink/junction retargeting, requiring every transition
 *    to report, each from its own event.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls `projectInputTopologyMayAffect` and `WatchTopology` on real temporary files and directories through recorded watchers, verifying both admission boundaries and end-to-end watch notifications.
 * @evidence contracts/testing.md#independent-expectations Authored reload-directory depth rules, same-size/restored-timestamp rewrites, atomic rename inodes, file creations/deletions and link targets define expected notification kinds and paths independently of the implementation.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts nested files under existing vs absent reload directories, immediate entries, same-tick in-place rewrites, atomic replacements, file creations/deletions, directory additions, concurrent deletions and symlink/junction retargeting.
 * @evidence contracts/testing.md#execution-ownership Unit test under src/features/watch with TestProject-owned directories, recorded watchers and a stub compiler-input callback; no compiler process or OS subscription starts.
 */
export async function test_watch_topology_skips_project_input_glob_walk_for_non_reload_and_tracked_file_edits(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-project-fast-path-"),
  );
  const external = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-project-fast-link-"),
  );
  const source = path.join(root, "packages", "human", "src", "index.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  const docs = path.join(root, "docs");
  const spec = path.join(docs, "spec.md");
  const peer = path.join(docs, "peer.md");
  const missingReloadDir = path.join(root, "missing-reload");
  const targetA = path.join(external, "a", "linked.json");
  const targetB = path.join(external, "b", "linked.json");

  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(path.dirname(targetA), { recursive: true });
  fs.mkdirSync(path.dirname(targetB), { recursive: true });
  fs.writeFileSync(source, "export const value = 1;\n", "utf8");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["packages"],
    }),
    "utf8",
  );
  const fixed = new Date("2020-01-02T03:04:05.000Z");
  fs.writeFileSync(spec, "before\n", "utf8");
  fs.utimesSync(spec, fixed, fixed);
  fs.writeFileSync(peer, "peer\n", "utf8");
  fs.writeFileSync(targetA, '{"v":1}\n', "utf8");
  fs.writeFileSync(targetB, '{"v":2}\n', "utf8");

  const windows = process.platform === "win32";
  const linksDir = path.join(root, "links");
  fs.mkdirSync(linksDir, { recursive: true });
  const linkAnchor = path.join(
    linksDir,
    windows ? "linked-dir" : "linked.json",
  );
  const linkedFile = windows
    ? path.join(linkAnchor, "linked.json")
    : linkAnchor;
  fs.symlinkSync(
    windows ? path.dirname(targetA) : targetA,
    linkAnchor,
    windows ? "junction" : "file",
  );

  // 1. Direct admission boundaries for non-recursive reloadDirectories.
  const identities = createProjectInputPathIdentityContext();
  const rootId = identities.resolve(root);
  const snapshot = {
    files: [linkedFile],
    globs: [path.join(docs, "**", "*.md")],
    reloadDirectories: [root, missingReloadDir],
    reloadFiles: [],
    root,
  };
  const previous = new Map<string, string>([
    [rootId.key, rootId.path],
    [identities.resolve(spec).key, identities.resolve(spec).path],
  ]);
  assert.equal(
    projectInputTopologyMayAffect(snapshot, source, previous, identities),
    false,
    "deep nested source beneath an existing reload directory must not trigger a project-input scan",
  );
  assert.equal(
    projectInputTopologyMayAffect(snapshot, root, previous, identities),
    true,
    "the reload directory itself must be admitted",
  );
  assert.equal(
    projectInputTopologyMayAffect(
      snapshot,
      path.join(root, "new-root-entry.json"),
      previous,
      identities,
    ),
    true,
    "an immediate entry of a reload directory must be admitted",
  );
  assert.equal(
    projectInputTopologyMayAffect(
      snapshot,
      path.join(missingReloadDir, "sub", "file.ts"),
      previous,
      identities,
    ),
    true,
    "a descendant of a previously absent reload directory must be admitted",
  );

  // 2. End-to-end WatchTopology tests for fast path and every fallback.
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        throw new Error("unexpected topology change");
      },
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [source],
  );
  try {
    topology.setProjectInputs({
      files: [linkedFile],
      globs: [path.join(docs, "**", "*.md")],
      reloadDirectories: [root, path.join(root, "packages", "human")],
      reloadFiles: [],
      root,
    });
    topology.refresh(false);
    await settleWatchEvents();
    changes.length = 0;

    // Unrelated nested source edit: compiler lane reports compiler edit,
    // project-input lane emits nothing.
    fs.writeFileSync(source, "export const value = 2;\n", "utf8");
    deliverWatchEvent(recorder.watchers, source, "change");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "compiler", path: source }],
      "nested source edit must not produce a project or config change",
    );
    changes.length = 0;

    // Fast path: same-size, restored-mtime rewrite of tracked glob regular file.
    fs.writeFileSync(spec, "BEFORE\n", "utf8");
    fs.utimesSync(spec, fixed, fixed);
    deliverWatchEvent(recorder.watchers, spec, "change");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: spec }],
      "same-size same-tick rewrite of tracked glob file must report",
    );
    changes.length = 0;

    // Fast path: atomic rename-over-file (new inode) of tracked glob regular file.
    const tmp = path.join(docs, "spec.md.tmp");
    fs.writeFileSync(tmp, "atomic replacement\n", "utf8");
    fs.renameSync(tmp, spec);
    deliverWatchEvent(recorder.watchers, spec, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: spec }],
      "atomic replacement of tracked glob file must report",
    );
    changes.length = 0;

    // Fallback: create a new matching glob file.
    const added = path.join(docs, "sub", "added.md");
    fs.mkdirSync(path.dirname(added), { recursive: true });
    fs.writeFileSync(added, "added\n", "utf8");
    deliverWatchEvent(recorder.watchers, added, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: added }],
      "newly created glob member must fall back to full walk and report",
    );
    changes.length = 0;

    // Fallback: delete a tracked glob file.
    fs.rmSync(added);
    deliverWatchEvent(recorder.watchers, added, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: added }],
      "deleted glob member must fall back to full walk and report",
    );
    changes.length = 0;

    // Fallback: new directory containing a matching file.
    const nestedDir = path.join(docs, "guides");
    const guide = path.join(nestedDir, "intro.md");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(guide, "guide\n", "utf8");
    deliverWatchEvent(recorder.watchers, nestedDir, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: nestedDir }],
      "created directory event must fall back to full walk and report",
    );
    changes.length = 0;

    // Concurrent deletion of another glob member while editing spec.md: each
    // event answers for the path it names (samchon/ttsc#2148).
    fs.rmSync(peer);
    fs.writeFileSync(spec, "after peer deleted\n", "utf8");
    deliverWatchEvent(recorder.watchers, spec, "change");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: spec }],
      "the edit reports the edited member alone",
    );
    changes.length = 0;
    deliverWatchEvent(recorder.watchers, peer, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      [{ kind: "project", path: peer }],
      "the vanished member's own event falls back to the full walk",
    );
    changes.length = 0;

    // Fallback: symlink/junction retargeting.
    fs.rmSync(linkAnchor, { recursive: true, force: true });
    fs.symlinkSync(
      windows ? path.dirname(targetB) : targetB,
      linkAnchor,
      windows ? "junction" : "file",
    );
    deliverWatchEvent(recorder.watchers, linkAnchor, "rename");
    await settleWatchEvents();
    assert.ok(
      changes.some((change) => change.kind === "project"),
      `retargeted link must report a project change: ${JSON.stringify(changes)}`,
    );
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
