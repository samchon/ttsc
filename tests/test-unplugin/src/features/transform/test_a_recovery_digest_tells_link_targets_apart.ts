import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { captureRecoveryTreeDigest } from "../../../../../packages/unplugin/src/core/transform/watch/captureRecoveryTreeDigest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the state of a failed compiler source changes when its link names
 * another directory, though both hold the same files.
 *
 * A failed compile runs again only when this state moves. A link that was
 * pointed at the repaired copy of a source must therefore move it. Names on
 * Linux are bytes, so two of them can decode to the same text.
 *
 * 1. Point one link at two directories with equal contents, and at the first one
 *    again, and compare the digests.
 * 2. On Linux, repeat it with two names that are not UTF-8 and differ in one byte.
 *
 * @evidence contracts/testing.md#behavioral-verification The digest is taken over real directories through a real link.
 * @evidence contracts/testing.md#independent-expectations The files are equal by construction, so only the target can part the digests. The first target must give its first digest again.
 * @evidence contracts/testing.md#distinguishing-cases Another target against the same one, and names that text tells apart against names that only bytes do.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary folders. The names that are no text exist on Linux alone and are removed by their bytes.
 */
export function test_a_recovery_digest_tells_link_targets_apart(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-recovery-link-target-"),
  );
  const link = path.join(root, "link");
  const named = (...suffix: number[]): Buffer =>
    Buffer.concat([
      Buffer.from(path.join(root, "source-")),
      Buffer.from(suffix),
    ]);
  const digestAt = (target: Buffer): string | null => {
    // A junction takes text only, and needs no privilege on Windows.
    if (process.platform === "win32")
      fs.symlinkSync(target.toString(), link, "junction");
    else fs.symlinkSync(target, link);
    try {
      return captureRecoveryTreeDigest(link);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
  };
  const ledger = new TestFailureLedger();
  for (const [name, targets] of [
    ["names that are text", [named(0x61), named(0x62)]],
    ...(process.platform === "linux"
      ? [["names that are bytes", [named(0xfe), named(0xff)]] as const]
      : []),
  ] as const)
    ledger.row(name, () => {
      const created: Buffer[] = [];
      const [first, second] = targets;
      const file = (directory: Buffer) =>
        Buffer.concat([directory, Buffer.from("/main.go")]);
      try {
        for (const directory of targets) {
          fs.mkdirSync(directory);
          created.push(directory);
          fs.writeFileSync(file(directory), "package main\n");
        }
        const before = digestAt(first!);
        assert.ok(before, "a readable source has a digest");
        const after = digestAt(second!);
        assert.ok(after, "the other target is readable too");
        assert.notEqual(after, before, "another target");
        assert.equal(digestAt(first!), before, "the same target again");
      } finally {
        for (const directory of created) {
          fs.rmSync(file(directory), { force: true });
          fs.rmdirSync(directory);
        }
      }
    });
  ledger.throwIfFailed("the target of a recovery source");
}
