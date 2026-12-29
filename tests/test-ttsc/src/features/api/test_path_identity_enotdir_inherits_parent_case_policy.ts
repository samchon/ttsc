import assert from "node:assert/strict";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { createFilesystemPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies path identity treats `ENOTDIR` on an existing regular file like a
 * missing directory and inherits its nearest existing ancestor folder's case
 * policy (matching Go `driver/pathidentity`).
 *
 * 1. Under a case-insensitive directory containing a regular file, resolving
 *    descendant paths beneath that regular file folds ASCII case identically to
 *    siblings in that folder on Linux, Darwin, and Windows dialects.
 * 2. Under a case-sensitive directory containing a regular file, descendant paths
 *    beneath that regular file preserve exact ASCII case.
 * 3. `createCaseSensitivityObservations` walks up past `ENOTDIR` to the containing
 *    directory rather than returning `undefined` (unknown).
 *
 * @evidence contracts/testing.md#behavioral-verification Calls `createFilesystemPathIdentityContext` and `createCaseSensitivityObservations` directly with injected `lstat`/`readdir`/`realpath` fixtures modeling regular files under insensitive and sensitive folders.
 * @evidence contracts/testing.md#independent-expectations Expected folded and preserved paths and case-sensitivity booleans are independently authored literals matching Go `driver/pathidentity`.
 * @evidence contracts/testing.md#distinguishing-cases Case-insensitive ancestor contrasts with case-sensitive ancestor; `ENOTDIR` (regular file) contrasts with `EACCES` (unreadable directory, which must remain `undefined`).
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit using injected filesystem stubs; performs no real disk IO or subprocess launch.
 */
export function test_path_identity_enotdir_inherits_parent_case_policy(): void {
  const ledger = new TestFailureLedger();

  const makeErrno = (code: string): NodeJS.ErrnoException =>
    Object.assign(new Error(code), { code });

  for (const [label, platform, root, dir, file] of [
    ["posix-linux", "linux", "/", "/work/dir", "/work/dir/leaf.txt"],
    ["posix-darwin", "darwin", "/", "/work/dir", "/work/dir/leaf.txt"],
    ["win32", "win32", "C:\\", "C:\\work\\dir", "C:\\work\\dir\\leaf.txt"],
  ] as const) {
    const pathApi = platform === "win32" ? path.win32 : path.posix;
    const alt = pathApi.join(dir, "LEAF.TXT");

    ledger.row(
      `${label}: insensitive ancestor folds suffix beneath regular file`,
      () => {
        const sameStat = {
          dev: 1n,
          ino: 100n,
          nlink: 1n,
          isDirectory: () => false,
        } as never;
        const realpath = (target: string): string => {
          const lower = target.toLowerCase();
          if (lower === file.toLowerCase()) return file;
          if (lower === dir.toLowerCase()) return dir;
          if (lower === pathApi.dirname(dir).toLowerCase())
            return pathApi.dirname(dir);
          if (lower === root.toLowerCase()) return root;
          if (lower.startsWith(file.toLowerCase() + pathApi.sep))
            throw makeErrno("ENOTDIR");
          throw makeErrno("ENOENT");
        };
        const readdir = (target: string): string[] => {
          if (target.toLowerCase() === file.toLowerCase())
            throw makeErrno("ENOTDIR");
          if (target.toLowerCase() === dir.toLowerCase()) return ["leaf.txt"];
          throw makeErrno("ENOENT");
        };
        const lstat = (target: string) => {
          if (
            target.toLowerCase() === file.toLowerCase() ||
            target.toLowerCase() === alt.toLowerCase()
          )
            return sameStat;
          throw makeErrno("ENOENT");
        };

        const observe = createCaseSensitivityObservations({
          platform,
          lstat,
          readdir,
          realpath,
        });
        assert.equal(observe(file), false);

        const ctx = createFilesystemPathIdentityContext({
          platform,
          lstat,
          readdir,
          realpath,
        });
        const upper = ctx.resolve(pathApi.join(file, "SubDir", "Child.ts"));
        const lower = ctx.resolve(pathApi.join(file, "subdir", "child.ts"));
        assert.equal(upper.key, lower.key);
      },
    );

    ledger.row(
      `${label}: sensitive ancestor preserves suffix beneath regular file`,
      () => {
        const realpath = (target: string): string => {
          if (target === file) return file;
          if (target === dir) return dir;
          if (target === pathApi.dirname(dir)) return pathApi.dirname(dir);
          if (target === root) return root;
          if (target.startsWith(file + pathApi.sep)) throw makeErrno("ENOTDIR");
          throw makeErrno("ENOENT");
        };
        const readdir = (target: string): string[] => {
          if (target === file) throw makeErrno("ENOTDIR");
          if (target === dir) return ["leaf.txt", "LEAF.TXT"];
          throw makeErrno("ENOENT");
        };
        const ctx = createFilesystemPathIdentityContext({
          platform,
          readdir,
          realpath,
        });
        const upper = ctx.resolve(pathApi.join(file, "SubDir", "Child.ts"));
        const lower = ctx.resolve(pathApi.join(file, "subdir", "child.ts"));
        assert.notEqual(upper.key, lower.key);
      },
    );
  }

  ledger.row("EACCES on directory stays unknown (undefined)", () => {
    const observe = createCaseSensitivityObservations({
      platform: "linux",
      readdir: () => {
        throw makeErrno("EACCES");
      },
    });
    assert.equal(observe("/restricted/dir"), undefined);
  });

  ledger.throwIfFailed("ENOTDIR path identity parity failed");
}
