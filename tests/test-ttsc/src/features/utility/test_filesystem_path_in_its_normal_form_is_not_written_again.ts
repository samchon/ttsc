import assert from "node:assert/strict";
import path from "node:path";

import { resolveFilesystemPath } from "../../../../../packages/ttsc/src/internal/pathIdentity/resolveFilesystemPath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that a path in its normal form is returned as it is, and every other
 * one as Node resolves it.
 *
 * A watch resolves the path of every member several times during its first
 * build. Node wrote each of them anew, which was a fifth of all the topology
 * thread allocated by then, and whoever kept a result kept a second text
 * (samchon/ttsc#2895).
 *
 * 1. Resolve each spelling for both systems, compare it with the path that is
 *    written beside it, and count the calls of Node's own resolution.
 * 2. Require no call for a path in its normal form and one for every other.
 * 3. Judge the resolution that wrote every path anew, and require its normal paths
 *    to fail.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function answers through Node's resolution, whose calls are counted; only that call writes a second text.
 * @evidence contracts/testing.md#independent-expectations Each expected path is a literal, and its row says whether the given spelling is normal.
 * @evidence contracts/testing.md#distinguishing-cases The resolution of before the repair gives the same answers and fails by its calls alone. Names that begin or end with dots contrast with `.` and `..` segments, and a drive's root, a share, a device prefix, a stream and slashes with an ordinary path.
 * @evidence contracts/testing.md#execution-ownership In-process and without files; nothing is started.
 */
export function test_filesystem_path_in_its_normal_form_is_not_written_again(): void {
  const rows = [
    ["linux", "/", "/", 1],
    ["linux", "/a/b.ts", "/a/b.ts", 0],
    ["linux", "/a/...", "/a/...", 0],
    ["linux", "/a/.b/..c/d./e..", "/a/.b/..c/d./e..", 0],
    ["linux", "/a/b/", "/a/b", 1],
    ["linux", "/a//b", "/a/b", 1],
    ["linux", "//a/b", "/a/b", 1],
    ["linux", "/a/./b", "/a/b", 1],
    ["linux", "/a/b/.", "/a/b", 1],
    ["linux", "/a/../b", "/b", 1],
    ["linux", "/a/b/..", "/a", 1],
    ["linux", "/a\\..\\b", "/a\\..\\b", 0],
    ["win32", "C:\\", "C:\\", 1],
    ["win32", "c:\\a\\b.ts", "c:\\a\\b.ts", 0],
    ["win32", "C:/a/b.ts", "C:\\a\\b.ts", 0],
    ["win32", "C:\\a\\.b\\..c\\d..", "C:\\a\\.b\\..c\\d..", 0],
    ["win32", "C:\\a\\", "C:\\a", 1],
    ["win32", "C:\\a\\\\b", "C:\\a\\b", 1],
    ["win32", "C:\\a\\.\\b", "C:\\a\\b", 1],
    ["win32", "C:\\a\\..\\b", "C:\\b", 1],
    ["win32", "C:\\a\\b:stream", "C:\\a\\b:stream", 1],
    ["win32", "\\\\server\\share\\a", "\\\\server\\share\\a", 1],
    ["win32", "\\\\?\\C:\\a\\b", "C:\\a\\b", 1],
    ["win32", "\\\\?\\UNC\\server\\share\\a", "\\\\server\\share\\a", 1],
  ] as const;
  const judge = (
    resolve: typeof resolveFilesystemPath,
    [platform, location, expected, calls]: (typeof rows)[number],
  ): void => {
    let called = 0;
    const counted = (native: (...parts: string[]) => string) => ({
      resolve: (...parts: string[]) => {
        ++called;
        return native(...parts);
      },
    });
    assert.equal(
      resolve(location, platform, {
        posix: counted(path.posix.resolve),
        win32: counted(path.win32.resolve),
      }),
      expected,
    );
    assert.equal(called, calls, "how often Node wrote the path anew");
  };
  const ledger = new TestFailureLedger();
  for (const row of rows)
    ledger.row(`${row[0]} ${row[1]}`, () => judge(resolveFilesystemPath, row));
  ledger.row("a relative path", () =>
    assert.equal(resolveFilesystemPath("a/../b"), path.resolve("b")),
  );

  // 3. The resolution before samchon/ttsc#2895.
  for (const row of rows.filter(([, , , calls]) => calls === 0))
    ledger.row(`${row[0]} ${row[1]}, written anew`, () =>
      assert.throws(
        () =>
          judge(
            (location, platform, native = path) =>
              platform === "win32"
                ? native.win32.resolve(location)
                : native.posix.resolve(location),
            row,
          ),
        /how often Node wrote the path anew/,
      ),
    );

  ledger.throwIfFailed("Paths were resolved wrongly");
}
