import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  isNetworkFolder,
  keepDrive,
} from "../../../../../packages/ttsc/src/internal/pathIdentity/keepDrive";
import { nativeRealpath } from "../../../../../packages/ttsc/src/internal/pathIdentity/nativeRealpath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredShares } from "../../internal/AuthoredShares";

/**
 * Verifies that the physical path of a file on a mapped network drive begins
 * with that drive, and that links on the way stay resolved.
 *
 * Windows answers `\\server\share\project` for `Z:\project`, and TypeScript 7.1
 * opens no network path. `ttsx` handed that answer to the compiler, so it
 * failed on a drive where `tsc` works (samchon/ttsc#3717).
 *
 * 1. Resolve every path of the table that the Go side reads too, and compare the
 *    result and the lookups with the values written beside it.
 * 2. Require that Windows alone answers by the share for each path that has to
 *    keep its drive.
 * 3. Name a path that was resolved without the native lookup.
 * 4. Tell the folders Windows reaches through a server, by a drive, a link or the
 *    share, from a local one, one out of reach and one of another system.
 *
 * @evidence contracts/testing.md#behavioral-verification The production functions run over authored answers of Windows, and the resulting path and the lookups are what a caller gets and pays.
 * @evidence contracts/testing.md#independent-expectations Each expected path and list of lookups is a literal beside its case, and the Go unit is held to the same literals.
 * @evidence contracts/testing.md#distinguishing-cases The native answer alone fails on each share reached by a drive, also by an extended path. A share asked by its name, a local link and another system keep that answer.
 * @evidence contracts/testing.md#execution-ownership In-process and without a network. Only the table is read, and nothing is started.
 */
export function test_a_file_on_a_mapped_drive_is_named_by_its_drive(): void {
  const share = "\\\\server\\share";
  const { answers, cases } = JSON.parse(
    fs.readFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "packages/ttsc/test/fixtures/unit/kept-drives.json",
      ),
      "utf8",
    ),
  ) as {
    answers: Record<string, string>;
    cases: {
      asked: string[];
      expected: string;
      name: string;
      path: string;
    }[];
  };
  const ledger = new TestFailureLedger();
  for (const row of cases) {
    // 1.
    ledger.row(row.name, () => {
      const asked: string[] = [];
      const answer = (location: string): string => {
        asked.push(location);
        const physical = answers[location];
        if (physical === undefined)
          throw Object.assign(new Error(`EPERM: ${location}`), {
            code: "EPERM",
          });
        return physical;
      };
      assert.equal(nativeRealpath(row.path, answer, "win32"), row.expected);
      assert.deepEqual(asked, row.asked, "what Windows was asked");
    });
    // 2.
    if (/^(?:\\\\\?\\)?[XYZ]:/i.test(row.path) && /^[XYZ]:/.test(row.expected))
      ledger.row(`${row.name}, answered by Windows alone`, () =>
        assert.match(answers[row.path]!, /^\\\\server\\/),
      );
  }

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

  // 3. `fs.realpathSync` keeps a drive but follows a local link to a share.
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
