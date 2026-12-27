import assert from "node:assert/strict";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { collectTopologyDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/collectTopologyDirectories";

/**
 * Verifies one context selects the separators and parents of watch keys
 * independently of the host running the comparison (#3216).
 *
 * 1. Describe a project, a nested holder and a sibling with the same prefix.
 * 2. Check containment and the roots needed for recursive watches.
 * 3. Require each actual parent between the holder and its project.
 *
 * @evidence contracts/testing.md#behavioral-verification The three watch operations share a supplied identity policy and operate on the same names.
 * @evidence contracts/testing.md#independent-expectations Authored drive, share and POSIX spellings specify every ancestor and the two disjoint roots.
 * @evidence contracts/testing.md#distinguishing-cases Using the process separator loses a nested path on another platform. Using the process parent walk can introduce a dot directory.
 * @evidence contracts/testing.md#execution-ownership The fixture supplies physical spellings and directory policy. No native probing or subscriptions are needed.
 */
export function test_watch_paths_follow_the_identity_context_across_parent_walks(): void {
  for (const [platform, project, sep] of [
    ["win32", "C:\\Work", "\\"],
    ["win32", "\\\\server\\share\\Work", "\\"],
    ["linux", "/Work", "/"],
  ] as const) {
    const identities = createProjectInputPathIdentityContext({
      platform,
      realpath: (name) => name,
      caseSensitive: () => true,
    });
    const parent = project + sep + "src";
    const leaf = parent + sep + "nested";
    const sibling = project + "-other";
    assert.equal(
      WatchPaths.isPathWithin(project, leaf, identities),
      true,
      "lost a descendant in the supplied path grammar",
    );
    assert.equal(WatchPaths.isPathWithin(project, sibling, identities), false);
    const directories = new Map([
      ["child", leaf],
      ["project", project],
      ["sibling", sibling],
    ]);
    assert.deepEqual(
      WatchPaths.outermostDirectories(directories, identities),
      new Set(["project", "sibling"]),
    );
    const walk = collectTopologyDirectories(
      [leaf, sibling],
      [project],
      identities,
    );
    const expected = new Set([project, parent, leaf, sibling]);
    assert.deepEqual(new Set(walk.directories.values()), expected);
    assert.deepEqual(new Set(walk.keys.keys()), expected);
  }
}
