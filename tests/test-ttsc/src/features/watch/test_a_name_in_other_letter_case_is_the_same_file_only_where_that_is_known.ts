import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an event that names a member in other letter case reaches the member
 * unless the directory is known to tell the two names apart.
 *
 * Windows can answer that a directory ignores letter case, that it does not, or
 * nothing at all. An unknown answer must join no two files, and it must not
 * lose an edit either, so such an event stays a candidate for the member.
 *
 * 1. Answer insensitive, sensitive and nothing for one directory.
 * 2. Compare a member that is not on the disk yet with its alias: only the
 *    insensitive directory gives both one key, and only the sensitive one says
 *    that they cannot match.
 * 3. Compare a file with a link to it: they are one file in all three.
 * 4. Plan an event that names the alias: the sensitive directory lists its members
 *    again, and the other two report the member.
 *
 * @evidence contracts/testing.md#behavioral-verification The real identity context and the real planner answer for the three authorities.
 * @evidence contracts/testing.md#independent-expectations What each answer of the system means for two names is written in the table.
 * @evidence contracts/testing.md#distinguishing-cases The unknown directory agrees with the sensitive one about the keys and with the insensitive one about the event, so neither can stand in for it. The link shows that a physical identity needs no answer.
 * @evidence contracts/testing.md#execution-ownership The unit owns an authored disk with the Windows spelling and runs on every system. It starts no process and no watch.
 */
export function test_a_name_in_other_letter_case_is_the_same_file_only_where_that_is_known(): void {
  const ledger = new TestFailureLedger();
  const directory = "C:\\project";
  const source = path.win32.join(directory, "Future.ts");
  const alias = path.win32.join(directory, "future.ts");
  const physical = path.win32.join(directory, "Target.ts");
  const linked = path.win32.join(directory, "Link.ts");
  const answers: {
    name: string;
    caseSensitive: boolean | undefined;
    oneKey: boolean;
    mayMatch: boolean;
    plan: ReturnType<typeof planCompilerDirectoryWatchEvent>;
  }[] = [
    {
      name: "insensitive",
      caseSensitive: false,
      oneKey: true,
      mayMatch: true,
      plan: { changes: [source], refresh: false },
    },
    {
      name: "sensitive",
      caseSensitive: true,
      oneKey: false,
      mayMatch: false,
      plan: { changes: [], refresh: true },
    },
    {
      name: "unknown",
      caseSensitive: undefined,
      oneKey: false,
      mayMatch: true,
      plan: { changes: [source], refresh: false },
    },
  ];
  for (const { name, caseSensitive, oneKey, mayMatch, plan } of answers) {
    const identities = createProjectInputPathIdentityContext({
      platform: "win32",
      caseSensitive: () => caseSensitive,
      realpath: (location) => {
        if (location === "C:\\" || location === directory) return location;
        if (location === physical || location === linked) return physical;
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    });
    ledger.row(`${name}: keys`, () => {
      assert.equal(
        identities.resolve(source).key === identities.resolve(alias).key,
        oneKey,
      );
      assert.equal(
        identities.lexicalKey(source) === identities.lexicalKey(alias),
        oneKey,
      );
    });
    ledger.row(`${name}: a possible match`, () =>
      assert.equal(identities.lexicalMatches(source, alias), mayMatch),
    );
    ledger.row(`${name}: a link`, () =>
      assert.equal(
        identities.resolve(physical).key,
        identities.resolve(linked).key,
      ),
    );
    ledger.row(`${name}: an event`, () =>
      assert.deepEqual(
        planCompilerDirectoryWatchEvent({
          changed: alias,
          event: "change",
          exists: (location) => location === source,
          identities,
          location: directory,
          platform: "win32",
          trackedFiles: new Map([[identities.lexicalKey(source), source]]),
        }),
        plan,
      ),
    );
  }
  ledger.throwIfFailed("letter case was judged beyond what is known");
}
