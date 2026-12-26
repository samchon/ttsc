import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { collectTopologyDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/collectTopologyDirectories";

/**
 * Verifies that only current directory spellings retain keys (#3198).
 *
 * 1. Keep a stable holder, a root and an adjacent external holder.
 * 2. Move another holder through 128 distinct branches of three directories.
 * 3. Drop the moving branch and bring it back under a folding parent.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walk returns the active watches and the keys carried to the next revision. The supplied lexical key operation records every request.
 * @evidence contracts/testing.md#independent-expectations The stable walk has three paths. Each new branch adds three, with no ancestor of the external holder. Only Moved changes under the new parent policy.
 * @evidence contracts/testing.md#distinguishing-cases Keeping historical keys grows storage and misses the new case policy. Recomputing every key repeats requests for the stable holders and root.
 * @evidence contracts/testing.md#execution-ownership All paths and case policies are authored. No directories are created or watched.
 */
export function test_watch_topology_releases_keys_of_departed_directories(): void {
  const root = path.resolve("project");
  const stable = path.join(root, "stable");
  const outside = path.join(root + "-other", "external");
  const fixed = [root, stable, outside];
  const branch = path.join(root, "branch0");
  const moved = path.join(branch, "Moved");
  const calls: string[] = [];
  const walk = (
    previous?: ReadonlyMap<string, string>,
    extra?: string,
    fold = false,
  ) => {
    const identities = createProjectInputPathIdentityContext({
      caseSensitive: (parent) => !fold || parent !== branch,
      realpath: (name) => name,
    });
    return collectTopologyDirectories(
      extra === undefined ? [stable, outside] : [stable, outside, extra],
      [root],
      {
        ...identities,
        lexicalKey: (location) => {
          calls.push(location);
          return identities.lexicalKey(location);
        },
      },
      previous,
    );
  };
  let current = walk();
  const initial = current.keys;
  const sizes = new Set<number>();
  for (let index = 0; index < 128; ++index) {
    const parent = path.join(root, "branch" + index);
    const middle = path.join(parent, "Moved");
    const leaf = path.join(middle, "leaf");
    current = walk(current.keys, leaf);
    sizes.add(current.keys.size);
    assert.deepEqual(
      new Set(current.directories.values()),
      new Set([...fixed, parent, middle, leaf]),
    );
  }
  assert.deepEqual(sizes, new Set([6]), "retained departed directory keys");
  assert.deepEqual(new Set(initial.keys()), new Set(fixed));
  current = walk(current.keys);
  assert.deepEqual(new Set(current.keys.keys()), new Set(fixed));
  assert.equal(calls.length, 3 + 128 * 3);
  calls.length = 0;
  current = walk(current.keys, moved, true);
  assert.deepEqual(new Set(calls), new Set([branch, moved]));
  assert.equal(calls.length, 2);
  const key = current.keys.get(moved)!;
  assert.equal(path.basename(key), "moved");
  assert.equal(current.directories.get(key), moved);
}
