import assert from "node:assert/strict";

import {
  isNetworkFolder,
  keepDrive,
} from "../../../../../packages/ttsc/src/internal/pathIdentity/keepDrive";
import { nativeRealpath } from "../../../../../packages/ttsc/src/internal/pathIdentity/nativeRealpath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredShares } from "../../internal/AuthoredShares";

/**
 * Verifies that the physical path of a file on a mapped network drive begins
 * with that drive, and that links on the way stay resolved.
 *
 * Windows answers `\\server\share\project` for `Z:\project`, and TypeScript 7.1
 * opens no network path. `ttsx` handed that answer to the compiler, so it
 * failed on a drive where `tsc` works (samchon/ttsc#3717).
 *
 * 1. Resolve paths over authored drives, links and shares, and compare each with
 *    the path written beside it and with the number of lookups.
 * 2. Name a path that was resolved without the native lookup.
 * 3. Judge the native answer alone, and require every file on a share that was
 *    asked by a drive to fail.
 * 4. Tell the folders Windows reaches through a server, by a drive, a link or the
 *    share, from a local one, one out of reach and one of another system.
 *
 * @evidence contracts/testing.md#behavioral-verification The production functions run over authored answers of Windows, and the resulting path and the lookups are what a caller gets and pays.
 * @evidence contracts/testing.md#independent-expectations Each expected path and count is a literal beside its layout.
 * @evidence contracts/testing.md#distinguishing-cases The native answer alone fails on each share reached by a drive. A share asked by its name, a local link and another system keep that answer.
 * @evidence contracts/testing.md#execution-ownership In-process and without files or a network; nothing is started.
 */
export function test_a_file_on_a_mapped_drive_is_named_by_its_drive(): void {
  const share = "\\\\server\\share";
  // [name, what leads where, asked, expected, lookups]
  const mapped = [
    ["a file", { "Z:\\": share }, "Z:\\app\\a.ts", "Z:\\app\\a.ts", 2],
    ["the root", { "Z:\\": share }, "Z:\\", "Z:\\", 2],
    ["another spelling", { "Z:\\": share }, "z:/app/../b", "Z:\\b", 2],
    ["a deep mapping", { "Z:\\": `${share}\\team\\x` }, "Z:\\a", "Z:\\a", 2],
    [
      "a link inside the share",
      { "Z:\\": share, "\\\\server\\share\\app\\pkg": `${share}\\libs\\pkg` },
      "Z:\\app\\pkg\\a.ts",
      "Z:\\libs\\pkg\\a.ts",
      2,
    ],
    [
      "a link above the mapped folder",
      {
        "Z:\\": `${share}\\team`,
        "\\\\server\\share\\team\\up": `${share}\\libs`,
      },
      "Z:\\up\\a.ts",
      "Z:\\up\\a.ts",
      3,
    ],
    [
      "a link to a share whose name begins like the mapped one",
      { "Z:\\": share, "\\\\server\\share\\far": "\\\\server\\share2" },
      "Z:\\far\\a.ts",
      "Z:\\far\\a.ts",
      3,
    ],
    [
      "a local link to a share",
      { "C:\\work\\app": `${share}\\app` },
      "C:\\work\\app\\a.ts",
      "C:\\work\\app\\a.ts",
      4,
    ],
    [
      "a file that itself links to a share",
      { "C:\\work\\a.ts": `${share}\\b.ts` },
      "C:\\work\\a.ts",
      "C:\\work\\a.ts",
      3,
    ],
  ] as const;
  const kept = [
    ["a local file", {}, "C:\\app\\a.ts", "C:\\app\\a.ts", 1],
    [
      "a local link",
      { "C:\\app\\pkg": "C:\\libs\\pkg" },
      "C:\\app\\pkg\\a.ts",
      "C:\\libs\\pkg\\a.ts",
      1,
    ],
    [
      "a link from the share to a local drive",
      { "Z:\\": share, "\\\\server\\share\\pkg": "C:\\libs\\pkg" },
      "Z:\\pkg\\a.ts",
      "C:\\libs\\pkg\\a.ts",
      1,
    ],
    ["a share", {}, `${share}\\a.ts`, `${share}\\a.ts`, 1],
    ["a share in slashes", {}, "//server/share/a.ts", `${share}\\a.ts`, 1],
  ] as const;
  type Row = (typeof mapped)[number] | (typeof kept)[number];
  const judge = (
    resolve: typeof nativeRealpath,
    [, leads, asked, expected, lookups]: Row,
  ): void => {
    const system = new AuthoredShares(leads);
    assert.equal(resolve(asked, system.realpath, "win32"), expected);
    assert.equal(system.asked.length, lookups, "how often Windows was asked");
  };
  const ledger = new TestFailureLedger();
  for (const row of [...mapped, ...kept])
    ledger.row(row[0], () => judge(nativeRealpath, row));

  ledger.row("a drive whose root is closed to the user", () =>
    assert.equal(
      nativeRealpath(
        "Z:\\app\\a.ts",
        new AuthoredShares({ "Z:\\": share }, ["Z:\\"]).realpath,
        "win32",
      ),
      "Z:\\app\\a.ts",
    ),
  );
  ledger.row("a file that does not resolve", () =>
    assert.throws(
      () =>
        nativeRealpath(
          "Z:\\gone.ts",
          new AuthoredShares({ "Z:\\": share }, ["Z:\\gone.ts"]).realpath,
          "win32",
        ),
      { code: "EPERM" },
    ),
  );
  ledger.row("two leading slashes on another system", () =>
    assert.equal(
      nativeRealpath("/app/a.ts", () => "//server/share/a.ts", "linux"),
      "//server/share/a.ts",
    ),
  );

  // 2. `fs.realpathSync` keeps a drive but follows a local link to a share.
  ledger.row("a path resolved another way", () => {
    const system = new AuthoredShares({ "C:\\work": `${share}\\team` });
    assert.equal(
      keepDrive(
        "C:\\work\\app",
        `${share}\\team\\app`,
        system.realpath,
        "win32",
      ),
      "C:\\work\\app",
    );
  });

  // 3. The lookup before samchon/ttsc#3717.
  for (const row of mapped)
    ledger.row(`${row[0]}, answered by Windows alone`, () =>
      assert.throws(
        () => judge((location, realpath) => realpath!(location), row),
        (error: { actual?: unknown }) => String(error.actual).startsWith(share),
      ),
    );

  // 4.
  for (const [name, leads, asked, closed, platform, expected] of [
    ["a mapped drive", { "Z:\\": share }, "Z:\\app", [], "win32", true],
    ["a link", { "C:\\work": share }, "C:\\work\\app", [], "win32", true],
    ["a share", {}, `${share}\\app`, [], "win32", true],
    ["a local folder", {}, "C:\\app", [], "win32", false],
    ["out of reach", { "Z:\\": share }, "Z:\\", ["Z:\\"], "win32", false],
    ["another system", { "Z:\\": share }, "Z:\\app", [], "linux", false],
  ] as const)
    ledger.row(`whether it lies on a server: ${name}`, () => {
      const system = new AuthoredShares(leads, [...closed]);
      assert.equal(isNetworkFolder(asked, system.realpath, platform), expected);
      assert.equal(system.asked.length, platform === "win32" ? 1 : 0);
    });

  ledger.throwIfFailed("A file on a share lost its drive");
}
