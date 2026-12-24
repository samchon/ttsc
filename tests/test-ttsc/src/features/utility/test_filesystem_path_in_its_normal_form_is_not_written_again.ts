import assert from "node:assert/strict";
import path from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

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
 * 1. Resolve each spelling for both systems and compare it with the path that is
 *    written beside it.
 * 2. Resolve 20,000 normal paths for each system and keep the results: they take
 *    no more than their places in the list.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function answers, and the heap of the engine is measured while its answers are held.
 * @evidence contracts/testing.md#independent-expectations Each expected path is a literal; the limit is the size of one reference and its spare half.
 * @evidence contracts/testing.md#distinguishing-cases Names that begin or end with dots contrast with `.` and `..` segments, and a drive's root, a share, a device prefix, a stream and slashes with an ordinary path.
 * @evidence contracts/testing.md#execution-ownership In-process and without files; nothing is started.
 */
export function test_filesystem_path_in_its_normal_form_is_not_written_again(): void {
  // 1.
  const ledger = new TestFailureLedger();
  for (const [platform, location, expected] of [
    ["linux", "/", "/"],
    ["linux", "/a/b.ts", "/a/b.ts"],
    ["linux", "/a/...", "/a/..."],
    ["linux", "/a/.b/..c/d./e..", "/a/.b/..c/d./e.."],
    ["linux", "/a/b/", "/a/b"],
    ["linux", "/a//b", "/a/b"],
    ["linux", "//a/b", "/a/b"],
    ["linux", "/a/./b", "/a/b"],
    ["linux", "/a/b/.", "/a/b"],
    ["linux", "/a/../b", "/b"],
    ["linux", "/a/b/..", "/a"],
    ["linux", "/a\\..\\b", "/a\\..\\b"],
    ["win32", "C:\\", "C:\\"],
    ["win32", "c:\\a\\b.ts", "c:\\a\\b.ts"],
    ["win32", "C:/a/b.ts", "C:\\a\\b.ts"],
    ["win32", "C:\\a\\.b\\..c\\d..", "C:\\a\\.b\\..c\\d.."],
    ["win32", "C:\\a\\", "C:\\a"],
    ["win32", "C:\\a\\\\b", "C:\\a\\b"],
    ["win32", "C:\\a\\.\\b", "C:\\a\\b"],
    ["win32", "C:\\a\\..\\b", "C:\\b"],
    ["win32", "C:\\a\\b:stream", "C:\\a\\b:stream"],
    ["win32", "\\\\server\\share\\a", "\\\\server\\share\\a"],
    ["win32", "\\\\?\\C:\\a\\b", "C:\\a\\b"],
    ["win32", "\\\\?\\UNC\\server\\share\\a", "\\\\server\\share\\a"],
  ] as const)
    ledger.row(`${platform} ${location}`, () =>
      assert.equal(resolveFilesystemPath(location, platform), expected),
    );
  ledger.row("a relative path", () =>
    assert.equal(resolveFilesystemPath("a/../b"), path.resolve("b")),
  );

  // 2.
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const used = (): number => {
    // The engine keeps the text of the last match until the next one.
    /./.exec(".");
    collect();
    return process.memoryUsage().heapUsed;
  };
  for (const [platform, folder] of [
    ["linux", "/a/folder/of/its/own/"],
    ["win32", "C:\\a\\folder\\of\\its\\own\\"],
  ] as const)
    ledger.row(`${platform}, kept`, () => {
      const given = Array.from({ length: COUNT }, (_, index) =>
        // One text of its own, not one the engine still has to join.
        Buffer.from(`${folder}member-${index}.ts`).toString(),
      );
      const before = used();
      const kept = given.map((file) => resolveFilesystemPath(file, platform));
      const each = (used() - before) / COUNT;
      assert.ok(each < 12, `${each} bytes for each path`);
      assert.deepEqual(kept, given);
    });
  ledger.throwIfFailed("Paths were resolved wrongly");
}

/** Paths to keep, enough to outweigh what else the heap holds. */
const COUNT = 20_000;
