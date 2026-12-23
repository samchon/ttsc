import assert from "node:assert/strict";
import path from "node:path";

import { differingWatchInputs } from "../../../../../packages/unplugin/src/core/bridge/differingWatchInputs";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which inputs differ between two generations of a project, by name and
 * not by place.
 *
 * The bridge runs the modules that read a differing input. One named too many
 * runs a module for nothing, and one left out keeps an old result.
 *
 * 1. Compare a kept, a moved, a new and a vanished input in another order, and the
 *    file membership of the project.
 * 2. Compare a routing config that joins, stays, moves and leaves.
 * 3. Compare a root that is named twice, as a file and as the owner of the
 *    membership.
 *
 * @evidence contracts/testing.md#behavioral-verification The production comparison is called with authored input lists.
 * @evidence contracts/testing.md#independent-expectations Each row states by its hashes and digests what moved.
 * @evidence contracts/testing.md#distinguishing-cases Order, presence, state, routing and a path that comes twice each decide one row.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; only the membership policy reads a temporary config.
 */
export function test_differing_watch_inputs_name_what_moved(): void {
  const project = TestProject.createProject({ "tsconfig.json": "{}" });
  const policy = readProjectMembershipPolicy(
    path.join(project, "tsconfig.json"),
  );
  const input = (name: string, hash: string): TtscWatchInput => ({
    evidence: {
      identity: name,
      missing: false,
      state: { codec: "host", hash },
    },
    file: path.resolve(name),
  });
  const membership = (digest: string): TtscWatchInput => ({
    evidence: {
      identity: "root",
      missing: false,
      state: { codec: "membership", digest, directories: [], policy },
    },
    file: path.resolve("root"),
  });
  const same = { files: new Set(), membership: false };

  // 1. Files and membership.
  const before = [input("kept", "1"), input("moved", "1"), input("gone", "1")];
  const after = [input("new", "1"), input("moved", "2"), input("kept", "1")];
  assert.deepEqual(
    differingWatchInputs(
      [...before, membership("1")],
      [membership("2"), ...after],
    ),
    {
      files: new Set(
        ["new", "moved", "gone"].map((name) => path.resolve(name)),
      ),
      membership: true,
    },
  );
  assert.deepEqual(differingWatchInputs(before, [...before]), same);
  assert.deepEqual(
    differingWatchInputs([membership("1")], [membership("1")]),
    same,
  );

  // 2. A routing config differs from its older state, and not by joining.
  const routing = (hash: string): TtscWatchInput => ({
    ...input("routing", hash),
    routes: true,
  });
  const routed = { ...same, files: new Set([path.resolve("routing")]) };
  for (const [previous, next, expected] of [
    [[], [routing("1")], same],
    [[routing("1")], [routing("1")], same],
    [[routing("1")], [routing("2")], routed],
    [[routing("1")], [], routed],
  ] as const)
    assert.deepEqual(differingWatchInputs(previous, next), expected);

  // 3. The compiler looks for packages in the root too, so its path comes twice.
  const root = input("root", "1");
  for (const [previous, next] of [
    [
      [root, membership("1")],
      [root, membership("1")],
    ],
    [
      [membership("1"), root],
      [root, membership("1")],
    ],
  ] as const)
    assert.deepEqual(differingWatchInputs(previous, next), same);
  assert.deepEqual(
    differingWatchInputs(
      [root, membership("1")],
      [input("root", "2"), membership("1")],
    ),
    { files: new Set([path.resolve("root")]), membership: false },
  );
  assert.deepEqual(differingWatchInputs([root], [root, membership("1")]), same);
}
