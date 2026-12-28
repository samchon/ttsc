import assert from "node:assert/strict";
import type fs from "node:fs";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a directory without a telling name asks the names above it.
 *
 * MacOS decides the case of names per volume. An empty directory can therefore
 * take the answer of a parent, but never across the border of its volume. An
 * error that is no absence leaves the question open.
 *
 * 1. Ask an empty directory of macOS whose own name, whose parent and whose volume
 *    give the answer.
 * 2. Ask a directory of Linux whose entries fail while they are compared.
 *
 * @evidence contracts/testing.md#behavioral-verification The production probe answers over supplied devices, real paths and errors.
 * @evidence contracts/testing.md#independent-expectations An authored volume finds a name in another case, finds a different entry, or finds none.
 * @evidence contracts/testing.md#distinguishing-cases A missing alternate climbs on, and a denied one ends without an answer. The same tree on two devices ends at the border.
 * @evidence contracts/testing.md#execution-ownership In-process calls over an authored filesystem.
 */
export function test_case_probes_climb_a_mac_volume_until_a_name_answers(): void {
  const failure = (code: string) =>
    Object.assign(new Error(code), { code }) as Error;
  const run = () => assert.fail("no command answers for this platform");
  const ledger = new TestFailureLedger();

  // 1. Each row gives the real path of what another case finds.
  const directory = "/Vol/Data/42";
  for (const [label, found, devices, expected, asked] of [
    [
      "the parent under another case",
      { "/Vol/dATA": "/Vol/Data" },
      {},
      false,
      ["/Vol/dATA"],
    ],
    [
      "another directory beside the parent",
      { "/Vol/dATA": "/Vol/dATA" },
      {},
      true,
      ["/Vol/dATA"],
    ],
    ["a name further up", { "/vOL": "/Vol" }, {}, false, ["/Vol/dATA", "/vOL"]],
    ["no name up to the root", {}, {}, undefined, ["/Vol/dATA", "/vOL"]],
    [
      "a volume that begins below the telling name",
      { "/Vol/dATA": "/Vol/Data" },
      { "/Vol/Data/42": 2n },
      undefined,
      [],
    ],
    [
      "a volume that begins at the telling name",
      { "/vOL": "/Vol" },
      { "/Vol/Data/42": 2n, "/Vol/Data": 2n },
      undefined,
      [],
    ],
    [
      "a name nobody may look at",
      { "/Vol/dATA": failure("EACCES"), "/vOL": "/Vol" },
      {},
      undefined,
      ["/Vol/dATA"],
    ],
  ] satisfies [
    string,
    Record<string, string | Error>,
    Record<string, bigint>,
    boolean | undefined,
    string[],
  ][])
    ledger.row(label, () => {
      const alternates: string[] = [];
      const answer = createCaseSensitivityObservations({
        lstat: (location) =>
          ({
            dev: (devices as Record<string, bigint>)[location] ?? 1n,
          }) as fs.BigIntStats,
        platform: "darwin",
        readdir: () => [],
        realpath: (location) => {
          if (directory.startsWith(location)) return location;
          alternates.push(location);
          const real = (found as Record<string, string | Error>)[location];
          if (typeof real === "string") return real;
          throw real ?? failure("ENOENT");
        },
        run,
      })(directory);
      assert.equal(answer, expected);
      assert.deepEqual(alternates, asked);
    });

  // 2. Two entries whose first one disappears or is denied.
  const stats = (ino: bigint) =>
    ({ dev: 1n, ino, isDirectory: () => false, nlink: 2n }) as fs.BigIntStats;
  const ask = (
    lstat: (location: string) => fs.BigIntStats,
    realpath: (location: string) => string,
  ) =>
    createCaseSensitivityObservations({
      lstat,
      platform: "linux",
      readdir: () => ["First", "Second"],
      realpath,
      run,
    })("/work");
  ledger.row("an alternate nobody may look at", () =>
    assert.equal(
      ask(
        () => {
          throw failure("EACCES");
        },
        () => assert.fail("nothing was found"),
      ),
      undefined,
    ),
  );
  ledger.row("a real path nobody may look at", () =>
    assert.equal(
      ask(
        () => stats(1n),
        () => {
          throw failure("EACCES");
        },
      ),
      undefined,
    ),
  );
  ledger.row("an entry that disappears leaves the answer to the next", () =>
    assert.equal(
      ask(
        () => stats(1n),
        (location) => {
          if (/first/i.test(location)) throw failure("ENOENT");
          return "/work/Second";
        },
      ),
      false,
    ),
  );
  ledger.throwIfFailed("case probes");
}
