import assert from "node:assert/strict";

import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredShares } from "../../internal/AuthoredShares";

/**
 * Verifies that a recorded place of the compiler holds for a file on a network
 * share, and that a moved file still withdraws it.
 *
 * TypeScript 7.1 answers the asked path where Windows names a share, while
 * Windows itself was compared with it. No build on a mapped drive was therefore
 * ever used again (samchon/ttsc#3717).
 *
 * 1. Compare recorded places with authored answers of Windows for drives, links
 *    and absent files.
 * 2. Judge the comparison with the answer of Windows alone, and require the places
 *    on a share to fail.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate decides over authored answers, and its verdict is what keeps or withdraws a build.
 * @evidence contracts/testing.md#independent-expectations The recorded places follow `osFSRealpath` of TypeScript 7.1, written as literals.
 * @evidence contracts/testing.md#distinguishing-cases The former comparison fails on a share alone. A moved local link, another file, an absent file and another system are refused by both.
 * @evidence contracts/testing.md#execution-ownership In-process and without files or a network; nothing is started.
 */
export function test_runtimeinputproof_accepts_the_place_the_compiler_names_on_a_share(): void {
  const share = "\\\\server\\share";
  const drive = { "Z:\\": share };
  const linked = {
    ...drive,
    "\\\\server\\share\\app\\pkg": `${share}\\libs\\pkg`,
  };
  const onShare = [
    ["the asked path", drive, "Z:\\app\\a.ts", "Z:\\app\\a.ts"],
    ["the asked path in slashes", drive, "Z:\\app\\a.ts", "Z:/app/a.ts"],
    ["the asked path through a link", linked, "Z:\\app\\pkg", "Z:\\app\\pkg"],
    ["the resolved link", linked, "Z:\\app\\pkg", "Z:\\libs\\pkg"],
  ] as const;
  const elsewhere = [
    ["another file of the share", linked, "Z:\\app\\pkg", "Z:\\b", false],
    ["a local file", {}, "C:\\a.ts", "C:\\a.ts", true],
    [
      "a moved local link",
      { "C:\\pkg": "C:\\libs\\new" },
      "C:\\pkg",
      "C:\\libs\\old",
      false,
    ],
    [
      "a local link that was no link",
      { "C:\\pkg": "C:\\libs\\new" },
      "C:\\pkg",
      "C:\\pkg",
      false,
    ],
    ["a file that appeared", drive, "Z:\\a.ts", null, false],
  ] as const;
  type Predicate = typeof RuntimeInputProof.compilerPlaceHolds;
  const { compilerPlaceHolds } = RuntimeInputProof;
  const former: Predicate = (file, answered, realpath) =>
    realpath!(file) === answered;
  const verdict = (
    holds: Predicate,
    [, leads, file, answered]:
      | (typeof onShare)[number]
      | (typeof elsewhere)[number],
  ): boolean =>
    holds(file, answered, new AuthoredShares(leads).realpath, "win32");

  const ledger = new TestFailureLedger();
  for (const row of onShare) {
    ledger.row(row[0], () =>
      assert.equal(verdict(compilerPlaceHolds, row), true),
    );
    // 2. The comparison before samchon/ttsc#3717.
    ledger.row(`${row[0]}, compared with Windows alone`, () =>
      assert.equal(verdict(former, row), false),
    );
  }
  for (const row of elsewhere)
    for (const holds of [compilerPlaceHolds, former])
      ledger.row(row[0], () => assert.equal(verdict(holds, row), row[4]));

  const absent = (): null => null;
  ledger.row("an absent file", () => {
    assert.equal(compilerPlaceHolds("Z:\\a.ts", null, absent, "win32"), true);
    assert.equal(
      compilerPlaceHolds("Z:\\a.ts", "Z:\\a.ts", absent, "win32"),
      false,
    );
  });
  ledger.row("two leading slashes on another system", () =>
    assert.equal(
      compilerPlaceHolds("/a", "/a", () => "//server/share/a", "linux"),
      false,
    ),
  );
  ledger.throwIfFailed("A place on a share was judged wrongly");
}
