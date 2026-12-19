import assert from "node:assert/strict";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TtscTransformPredecessors } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformPredecessors";
import type { TtscProjectDirectorySnapshot } from "../../../../../packages/unplugin/src/core/transform/project/TtscProjectDirectorySnapshot";

/**
 * Verifies the next compile of a project certifies a change set only when the
 * walk before it shows that file contents alone changed.
 *
 * The resident host trusts a complete certificate for the files it does not
 * list (samchon/ttsc#2164). A certificate that called an added file, a removed
 * file or a changed directory listing complete would leave the host's Program
 * on the old membership, so those cases must ask the host to rebuild.
 *
 * 1. Certify an unchanged walk and a content edit, and require the changed files
 *    as absolute paths with `complete`.
 * 2. Certify an added file, a removed file, a changed listing, an incomplete walk
 *    and a moved project root, and require `invalidate`.
 * 3. Require every request to name the predecessor's result, and the lease owner
 *    only when one is given.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls TtscTransformPredecessors.certify and compares the request it returns.
 * @evidence contracts/testing.md#independent-expectations Hashes and listings are written by hand, and the expected changed paths are resolved from the authored root.
 * @evidence contracts/testing.md#distinguishing-cases A content edit certifies while an addition, a removal, a listing change, an incomplete walk and another root invalidate; an irrelevant directory's listing does not matter.
 * @evidence contracts/testing.md#execution-ownership The case runs in memory.
 */
export function test_transform_predecessor_certifies_only_content_changes(): void {
  const root = path.resolve("project");
  const directories = (
    signature: string,
    output = "o1",
  ): TtscProjectDirectorySnapshot[] => [
    { path: root, relevant: true, signature },
    { path: path.join(root, "dist"), relevant: false, signature: output },
  ];
  const result = { type: "success" as const, typescript: {} };
  const predecessor = {
    inputHashes: { "a.ts": "a1", "b.ts": "b1" },
    projectDirectories: directories("s1"),
    projectRoot: root,
    result,
  } as unknown as TtscCachedProjectTransform;
  const walk = (
    hashes: Record<string, string>,
    signature = "s1",
    complete = true,
  ) => ({
    complete,
    directoryComplete: complete,
    hashes,
    projectDirectories: directories(signature, "o2"),
  });
  const certify = (
    current: ReturnType<typeof walk>,
    projectRoot = root,
    lease?: object,
  ) =>
    TtscTransformPredecessors.certify(predecessor, current, projectRoot, lease);

  assert.deepEqual(certify(walk({ "a.ts": "a1", "b.ts": "b1" })), {
    previous: result,
    changed: [],
    complete: true,
  });
  assert.deepEqual(
    TtscTransformPredecessors.certify(
      { ...predecessor, programGeneration: "host-1" },
      walk({ "a.ts": "a2", "b.ts": "b1" }),
      root,
      undefined,
    ),
    {
      previous: result,
      programGeneration: "host-1",
      changed: [path.join(root, "a.ts")],
      complete: true,
    },
  );
  const owner = {};
  assert.deepEqual(certify(walk({ "a.ts": "a2", "b.ts": "b1" }), root, owner), {
    previous: result,
    lease: owner,
    changed: [path.join(root, "a.ts")],
    complete: true,
  });
  for (const current of [
    walk({ "a.ts": "a1", "b.ts": "b1", "c.ts": "c1" }),
    walk({ "a.ts": "a1" }),
    walk({ "a.ts": "a1", "c.ts": "b1" }),
    walk({ "a.ts": "a1", "b.ts": "b1" }, "s2"),
    walk({ "a.ts": "a1", "b.ts": "b1" }, "s1", false),
  ])
    assert.deepEqual(certify(current), { previous: result, invalidate: true });
  assert.deepEqual(
    certify(walk({ "a.ts": "a1", "b.ts": "b1" }), path.resolve("elsewhere")),
    { previous: result, invalidate: true },
  );
}
