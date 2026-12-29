import assert from "node:assert/strict";

import { bufferResidentCheckEntryRequests } from "../../../../../packages/ttsc/src/compiler/internal/build/bufferResidentCheckEntryRequests";
import { takeResidentCheckEntryRequest } from "../../../../../packages/ttsc/src/compiler/internal/build/takeResidentCheckEntryRequest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Request = Parameters<typeof bufferResidentCheckEntryRequests>[2];

/**
 * Verifies the names that gather for a deferred check are bounded, and those of
 * one cycle never are.
 *
 * While an earlier check keeps failing, the names of every cycle gather for the
 * later one. Past 1,024 of them the host is told to read everything, which
 * costs less than the names (samchon/ttsc#2877).
 *
 * 1. Report one cycle of 1,025 names: each is handed over, and the request still
 *    vouches for them.
 * 2. Gather 1,024 names twice, and 1,023 beside one external input: both fit.
 * 3. Gather one name more, of either kind: the request is an invalidation alone,
 *    and the paths it gives up are never read. A later cycle adds its names to
 *    the invalidation.
 *
 * @evidence contracts/testing.md#behavioral-verification The production buffer takes each cycle's request, and the production consumer hands over what it gathered.
 * @evidence contracts/testing.md#independent-expectations The limit of 1,024 is written out here, and each expected request lists the authored names themselves.
 * @evidence contracts/testing.md#distinguishing-cases One cycle beyond the limit against two; a union exactly at the limit against one past it; a large list before and after a small one, whose first element counts its reads.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored lists; no process, file or timer is involved.
 */
export const test_gathered_watch_names_give_way_to_an_invalidation_past_a_limit =
  (): void => {
    const names = (count: number): string[] =>
      Array.from(
        { length: count },
        (_, index) => `/virtual/src/${String(index).padStart(4, "0")}.ts`,
      );
    const gather = (requests: readonly Request[]): Request => {
      const pending: Parameters<typeof bufferResidentCheckEntryRequests>[0] =
        new Map();
      for (const request of requests)
        bufferResidentCheckEntryRequests(
          pending,
          [{ entryIndex: 0, key: "resident" }],
          request,
        );
      return takeResidentCheckEntryRequest(pending, 0);
    };
    let reads = 0;
    const paths = (file: string) =>
      new Proxy([file], {
        get(target, key, receiver) {
          if (key === "0") ++reads;
          return Reflect.get(target, key, receiver);
        },
      });
    const small = {
      changed: paths("/virtual/src/initial.ts"),
      external: paths("/virtual/spec/initial.md"),
    };
    const checkout = { changed: names(1025), complete: true as const };
    const full = { changed: names(1024) };
    const external = ["/virtual/spec/a.md"];
    const next = {
      changed: ["/virtual/src/next.ts"],
      external: ["/virtual/spec/next.md"],
    };

    const ledger = new TestFailureLedger();
    const rows: [name: string, requests: Request[], expected: Request][] = [
      ["one cycle keeps every name", [checkout], checkout],
      ["equal names count once", [full, full], full],
      [
        "a union at the limit",
        [{ changed: names(1023) }, { external }],
        { changed: names(1023), external },
      ],
      [
        "past the limit the host reads everything",
        [{ changed: names(1024), complete: true }, { external }],
        { invalidate: true },
      ],
      [
        "a later cycle adds its names to the invalidation",
        [full, { external }, next],
        { ...next, invalidate: true },
      ],
    ];
    for (const [name, requests, expected] of rows)
      ledger.row(name, () => assert.deepEqual(gather(requests), expected));

    ledger.row("the counted list tells its reads", () => {
      reads = 0;
      assert.deepEqual([...small.changed], ["/virtual/src/initial.ts"]);
      assert.equal(reads, 1);
    });
    for (const [name, requests] of [
      ["a cycle beyond the limit after a small one", [small, checkout]],
      ["a cycle beyond the limit before a small one", [checkout, small]],
      ["a cycle at the limit after a small one", [small, full]],
      ["a cycle at the limit before a small one", [full, small]],
    ] as const)
      ledger.row(name, () => {
        reads = 0;
        assert.deepEqual(gather(requests), { invalidate: true });
        assert.equal(reads, 0, "discarded watch paths were read");
      });
    ledger.throwIfFailed("the bound of gathered watch names failed");
  };
