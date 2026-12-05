import assert from "node:assert/strict";
import path from "node:path";

import { withWorkspaceInputFiles } from "../../../../../packages/ttsc/src/compiler/internal/build/withWorkspaceInputFiles";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";

/**
 * Verifies consulted workspace inputs join a project-input snapshot as exact
 * files without disturbing the rules' own inputs.
 *
 * The watcher registers declared spellings when a snapshot carries them, so a
 * path missing from either list would go unwatched (samchon/ttsc#1994).
 *
 * 1. Merge into a snapshot with declared lists and one without.
 * 2. Require deduplication, untouched globs and reload lists, and no mutation.
 * 3. Require an empty merge to return the snapshot itself.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production merge and compares the returned snapshot and the frozen original.
 * @evidence contracts/testing.md#independent-expectations Literal file lists built from the test's root fix the expected union and order.
 * @evidence contracts/testing.md#distinguishing-cases A path already present in files, a new path, declared present versus absent, and an empty list each take a different branch.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export; the merge is pure, so no fixture is allocated.
 */
export function test_workspace_input_files_join_both_snapshot_file_lists(): void {
  const root = path.resolve("/project");
  const rule = path.join(root, "rules.json");
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const modules = path.join(root, "node_modules", ".modules.yaml");
  const declared = path.join(root, "declared-rules.json");
  const snapshot: ITtscProjectInputSnapshot = Object.freeze({
    root,
    files: Object.freeze([rule, manifest]),
    globs: Object.freeze([path.join(root, "docs", "**", "*.md")]),
    reloadFiles: Object.freeze([path.join(root, "lint.config.ts")]),
    declared: Object.freeze({
      files: Object.freeze([declared]),
      globs: Object.freeze(["docs/**/*.md"]),
      reloadFiles: Object.freeze(["lint.config.ts"]),
    }),
  });

  assert.deepEqual(withWorkspaceInputFiles(snapshot, [manifest, modules]), {
    ...snapshot,
    files: [rule, manifest, modules],
    declared: { ...snapshot.declared, files: [declared, manifest, modules] },
  });
  assert.deepEqual(snapshot.files, [rule, manifest], "no mutation");

  const { declared: _, ...bare } = snapshot;
  assert.deepEqual(withWorkspaceInputFiles(bare, [modules]), {
    ...bare,
    files: [rule, manifest, modules],
  });
  assert.equal(
    "declared" in withWorkspaceInputFiles(bare, [modules]),
    false,
    "an absent declared list is not invented",
  );
  assert.equal(withWorkspaceInputFiles(snapshot, []), snapshot);
}
