import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch snapshot cannot wait for a FIFO writer (#3188).
 *
 * 1. Capture each reader's open flags before passing them to the filesystem.
 * 2. Compare the digest, file kind and absence for the same paths.
 * 3. Where supported, follow a source link without enabling blocking opens.
 * 4. Refuse to open a file that stands: its state is told without a digest. A path
 *    that no system accepts has no state.
 *
 * @evidence contracts/testing.md#behavioral-verification Both snapshot paths perform their real descriptor operations through a recorded open.
 * @evidence contracts/testing.md#independent-expectations The platform constants determine the required flags. The authored source supplies the expected bytes.
 * @evidence contracts/testing.md#distinguishing-cases A blocking open can stall before the kind check. Refusing all links or reading a directory as a file changes the results.
 * @evidence contracts/testing.md#execution-ownership Only test-owned paths are opened. No pipe writer, native watch or timeout is involved.
 */
export async function test_watch_file_snapshot_avoids_waiting_for_pipe_writers(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-snapshot-flags-");
  const source = path.join(root, "file.ts");
  const text = "export const value = 7;\n";
  fs.writeFileSync(source, text);
  const hash = crypto.hash("sha256", text, "hex");
  const paths = new Map([
    [source, hash],
    [root, ""],
    [path.join(root, "missing.ts"), ""],
  ]);
  if (process.platform !== "win32") {
    const link = path.join(root, "linked.ts");
    fs.symlinkSync(source, link);
    paths.set(link, hash);
  }
  const expected = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
  for (const [file, fingerprint] of paths) {
    const opened: number[] = [];
    const sync = WatchFileSnapshot.read(file, (name, flags) => {
      opened.push(flags);
      return fs.openSync(name, flags);
    });
    const asyncRead = await WatchFileSnapshot.readAsync(file, (name, flags) => {
      opened.push(flags);
      return fs.promises.open(name, flags);
    });
    assert.deepEqual(
      opened,
      [expected, expected],
      "both opens must avoid waiting for a pipe writer",
    );
    for (const result of [sync, asyncRead]) {
      assert.equal(result.fingerprint, fingerprint);
      if (file === root) assert.ok(result.stats?.isDirectory());
      else if (fingerprint) assert.ok(result.stats?.isFile());
      else assert.equal(result.stats, undefined);
    }
  }

  const refuse = () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  for (const result of [
    WatchFileSnapshot.read(source, refuse),
    await WatchFileSnapshot.readAsync(source, async () => refuse()),
  ]) {
    assert.equal(result.fingerprint, "");
    assert.equal(result.stats?.size, BigInt(text.length));
  }
  assert.equal(WatchFileSnapshot.stat("a\0b"), undefined);
}
