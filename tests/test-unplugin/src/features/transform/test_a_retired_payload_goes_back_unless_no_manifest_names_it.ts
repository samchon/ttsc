import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a prune removes a payload only after it moved the file aside and
 * then found no manifest that names it.
 *
 * Another worker may name a payload between the listing of a prune and the
 * removal. If the second listing fails, nothing proves that nobody did.
 *
 * 1. Keep one payload, and retire two of which the second listing names one.
 * 2. Fail the second listing.
 * 3. Refuse to move the payloads.
 * 4. Retire from a store that has no payloads.
 *
 * @evidence contracts/testing.md#behavioral-verification The real retirement runs over real files. The listing and the rename are supplied, and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations Each file bears a literal label, and the second listing is a literal set. The test wrote the date of two days before, so a moved file must look younger than one.
 * @evidence contracts/testing.md#distinguishing-cases A named against an unnamed payload, a complete against a failed listing, a refused move, and the half file of a dead against that of a live writer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a temporary store for each row. The operations are supplied, so every system runs every row.
 */
export async function test_a_retired_payload_goes_back_unless_no_manifest_names_it(): Promise<void> {
  const [kept, named, orphan] = ["kept", "named", "orphan"].map((label) =>
    crypto.createHash("sha256").update(label).digest("hex"),
  ) as [string, string, string];
  const dead = 0x7fffffff;
  const half = (pid: number): string => `${kept}.${pid}.0.tmp`;
  const live = half(process.pid);
  const refuse = (code: string) => async (): Promise<never> => {
    throw Object.assign(new Error(code), { code });
  };
  const native = fs.promises;
  const ledger = new TestFailureLedger();
  for (const row of [
    {
      label: "one is named again",
      expected: [kept, named],
      listed: async () => new Set([named]),
      listings: 1,
      rename: native.rename,
    },
    {
      label: "the listing fails",
      expected: [kept, named, orphan],
      listed: refuse("EIO"),
      listings: 1,
      rename: native.rename,
    },
    {
      label: "no payload can be moved",
      expected: [kept, named, orphan],
      listed: async () => new Set<string>(),
      listings: 0,
      rename: refuse("EPERM"),
    },
  ])
    await ledger.rowAsync(row.label, async () => {
      const store = createSharedCompileStore();
      const old = new Date(Date.now() - 48 * 3_600_000);
      fs.mkdirSync(path.dirname(store.payload(kept)));
      for (const name of [kept, named, orphan, live, half(dead)]) {
        fs.writeFileSync(store.payload(name), name);
        fs.utimesSync(store.payload(name), old, old);
      }
      // What a callback throws is an answer to the prune, so each one records.
      const absent: string[] = [];
      let listings = 0;
      let aside: string[] = [];
      let youngest = Number.POSITIVE_INFINITY;
      await SharedCompilePayloads.retire(
        store.directory,
        new Set([kept]),
        async () => {
          listings++;
          aside = store
            .payloads()
            .filter((name) => name.endsWith(".tmp") && name !== live);
          for (const name of aside)
            youngest = Math.min(
              youngest,
              fs.statSync(store.payload(name)).mtimeMs,
            );
          return row.listed();
        },
        (owner, file) => {
          if (!fs.existsSync(file)) absent.push(file);
          return owner === String(dead);
        },
        { ...native, rename: row.rename },
      );
      assert.deepEqual(absent, [], "the age of each half file can be read");
      assert.deepEqual(store.payloads(), [...row.expected, live].sort());
      assert.equal(listings, row.listings);
      if (listings === 0) return;
      assert.equal(aside.length, 2, "both are aside before the listing");
      // Another process table removes what was not written for a day
      // (samchon/ttsc#2521).
      assert.ok(
        youngest > old.getTime() + 24 * 3_600_000,
        "a payload that is moved aside counts as just written",
      );
    });
  await ledger.rowAsync("a store without payloads", async () => {
    let listings = 0;
    await SharedCompilePayloads.retire(
      createSharedCompileStore().directory,
      new Set(),
      async () => {
        listings++;
        return new Set();
      },
      () => true,
      native,
    );
    assert.equal(listings, 0, "nothing needs a listing");
  });
  ledger.throwIfFailed("the retirement of payloads");
}
