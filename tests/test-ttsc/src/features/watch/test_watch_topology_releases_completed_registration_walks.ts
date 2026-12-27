import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the last registration batch releases the walk (#3527).
 *
 * 1. Walk a source directory, then add a child and a grandchild in turn.
 * 2. Require each exactly once and check what the exhausted walk retains.
 *
 * @evidence contracts/testing.md#behavioral-verification IncludedDirectories settles its own readings after each real directory creation. Inspect the visited set only after observing both empty answers.
 * @evidence contracts/testing.md#independent-expectations Each new parent has one new child. The config names a base, an absent file and a type root that later events still need.
 * @evidence contracts/testing.md#distinguishing-cases Dropping history early repeats existing children. Keeping it after exhaustion retains paths without a pending parent.
 * @evidence contracts/testing.md#execution-ownership This unit owns its temporary config and tree. No compiler or backend starts.
 */
export function test_watch_topology_releases_completed_registration_walks(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-walk-"));
  const src = path.join(root, "src");
  const prior = path.join(src, "prior");
  const child = path.join(src, "child");
  const leaf = path.join(child, "leaf");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(prior, { recursive: true });
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: { typeRoots: ["types"], types: ["*"] },
      files: ["missing.ts"],
      include: ["src"],
    }),
  );
  const readings = new DirectoryReadings();
  const roots = new IncludedDirectories(
    [readProjectConfig({ cwd: root, tsconfig })],
    () => false,
    readings,
  );
  const next = () => roots.next(readings).map(({ directory }) => directory);
  assert.deepEqual(next(), [src, prior]);
  fs.mkdirSync(child);
  assert.deepEqual(next(), [child]);
  fs.mkdirSync(leaf);
  assert.deepEqual(next(), [leaf]);
  assert.deepEqual(next(), []);
  assert.deepEqual(next(), []);
  assert.deepEqual(roots.bases, [src]);
  assert.deepEqual(roots.named, [path.join(root, "missing.ts")]);
  assert.deepEqual(roots.typeRoots, [path.join(root, "types")]);
  assert.equal(roots["walked"].size, 0, "retained completed directory walk");
}
