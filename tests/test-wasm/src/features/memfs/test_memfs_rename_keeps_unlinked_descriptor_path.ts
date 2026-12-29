import { createMemFS } from "@ttsc/wasm";
import assert from "node:assert/strict";

import { callMutation, openFd, readFdText } from "../../internal/callbackFs";

/**
 * Verifies MemFS rename updates only descriptors pointing to moved nodes.
 *
 * A descriptor opened before unlink keeps its detached inode. Creating a new
 * file at the same path and renaming it must not rewrite the detached
 * descriptor's path to the unrelated destination.
 *
 * 1. Create `/a` with "OLD", open it read-only, and unlink `/a`.
 * 2. Create a new `/a` with "NEW" and rename `/a` to `/b`.
 * 3. Attempt a forbidden write through the detached fd and assert its `EBADF`
 *    error retains path `/a`, while the fd still reads "OLD" and `/b` holds
 *    "NEW".
 *
 * @evidence contracts/testing.md#behavioral-verification createMemFS rename updates descriptor paths by moved inode identity; the detached read-only descriptor rejects write with EBADF naming `/a` and keeps reading "OLD".
 * @evidence contracts/testing.md#independent-expectations Unlinking detaches the old inode from `/a`, so renaming a later `/a` to `/b` cannot move that inode; `/a`, "OLD" and "NEW" are authored literals.
 * @evidence contracts/testing.md#distinguishing-cases A replacement file sharing the unlinked descriptor's path separates inode-based reparenting from string-prefix matching; a moved live descriptor is covered in test_memfs_rename_directory_reparents_descendants_and_descriptors.
 * @evidence contracts/testing.md#execution-ownership Runs createMemFS and its callback fs methods in-process with no real filesystem or subprocess.
 */
export const test_memfs_rename_keeps_unlinked_descriptor_path =
  async (): Promise<void> => {
    const host = createMemFS();
    host.writeFile("/a", "OLD");
    const detachedFd = await openFd(host.fs, "/a", 0);
    await callMutation((cb) => host.fs.unlink("/a", cb));

    host.writeFile("/a", "NEW");
    const liveFd = await openFd(host.fs, "/a", 0);
    await callMutation((cb) => host.fs.rename("/a", "/b", cb));

    const writeErr = await new Promise<NodeJS.ErrnoException | null>(
      (resolve) =>
        host.fs.write(detachedFd, new Uint8Array([1]), 0, 1, null, (err) =>
          resolve(err),
        ),
    );
    assert.ok(writeErr !== null, "expected EBADF on read-only detached fd");
    assert.equal(writeErr.code, "EBADF");
    assert.equal(writeErr.path, "/a");

    const liveErr = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      host.fs.write(liveFd, new Uint8Array([1]), 0, 1, null, (err) =>
        resolve(err),
      ),
    );
    assert.ok(liveErr !== null, "expected EBADF on read-only live fd");
    assert.equal(liveErr.code, "EBADF");
    assert.equal(liveErr.path, "/b");

    assert.equal(await readFdText(host.fs, detachedFd, 3), "OLD");
    assert.equal(await readFdText(host.fs, liveFd, 3), "NEW");
    assert.equal(host.readFileText("/b"), "NEW");
  };
