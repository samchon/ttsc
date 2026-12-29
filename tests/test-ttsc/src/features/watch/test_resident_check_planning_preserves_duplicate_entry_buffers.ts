import assert from "node:assert/strict";

import { bufferResidentCheckEntryRequests } from "../../../../../packages/ttsc/src/compiler/internal/build/bufferResidentCheckEntryRequests";
import { planResidentCheckEntries } from "../../../../../packages/ttsc/src/compiler/internal/build/planResidentCheckEntries";
import { takeResidentCheckEntryRequest } from "../../../../../packages/ttsc/src/compiler/internal/build/takeResidentCheckEntryRequest";

/**
 * Verifies duplicate resident check entries share a process, not pending state.
 *
 * A resident process is keyed by binary, plugin name, and native arguments. The
 * same configured entry may therefore execute twice through one process, while
 * each entry still needs its own complete filesystem-change stream.
 *
 * 1. Plan two identical synthetic check entries and require one shared key.
 * 2. Count path reads when buffering an already normalized request. Consume one
 *    entry and require only the deferred entry to retain both cycles.
 * 3. Merge equal paths, an invalidation and requests that vouch for their paths.
 * 4. Buffer for an entry without a resident process: it gets no slot.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls planResidentCheckEntries, bufferResidentCheckEntryRequests and takeResidentCheckEntryRequest to preserve separate entry positions and change delivery despite equal process keys.
 * @evidence contracts/testing.md#independent-expectations Literal initial/next path lists establish exactly what each independently indexed entry receives. Duplicate-path union and sticky invalidation follow the delivery contract.
 * @evidence contracts/testing.md#distinguishing-cases Duplicate entries share a key but retain separate pending deltas; consumption releases only its slot, missing consumption rejects, duplicate paths collapse, invalidation stays sticky and a merged request is complete only if both were. An entry without a key acquires no delivery slot beside one that has one.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; it uses a synthetic plugin description and a local pending map to call planResidentCheckEntries, bufferResidentCheckEntryRequests and takeResidentCheckEntryRequest. No resident process, native binary or file is involved.
 */
export const test_resident_check_planning_preserves_duplicate_entry_buffers =
  (): void => {
    const plugin = {
      binary: "/virtual/plugin",
      capabilities: { residentCheck: true },
      config: { transform: "@ttsc/lint" },
      kind: "executable",
      name: "@ttsc/lint",
      source: "/virtual/plugin-source",
      stage: "check",
    } as const;
    const args = [
      "check",
      "--tsconfig=/virtual/tsconfig.json",
      '--plugins-json=[{"name":"@ttsc/lint","stage":"check"},{"name":"@ttsc/lint","stage":"check"}]',
      "--cwd=/virtual",
    ];
    const checks = planResidentCheckEntries([plugin, { ...plugin }], () => [
      ...args,
    ]);

    assert.equal(checks.length, 2);
    assert.deepEqual(
      checks.map((check) => check.entryIndex),
      [0, 1],
    );
    assert.deepEqual(checks[0]!.args, checks[1]!.args);
    assert.notEqual(checks[0]!.key, undefined);
    assert.equal(checks[0]!.key, checks[1]!.key);

    const pending: Parameters<typeof bufferResidentCheckEntryRequests>[0] =
      new Map();
    let reads = 0;
    const paths = (file: string) =>
      new Proxy([file], {
        get(target, key, receiver) {
          if (key === "0") ++reads;
          return Reflect.get(target, key, receiver);
        },
      });
    const initial = {
      changed: paths("/virtual/src/initial.ts"),
      external: paths("/virtual/spec/initial.md"),
    };
    bufferResidentCheckEntryRequests(pending, checks, initial);
    assert.equal(reads, 0, "fresh entries rescanned normalized watch paths");
    const first = takeResidentCheckEntryRequest(pending, 0);
    assert.deepEqual(first, {
      changed: ["/virtual/src/initial.ts"],
      external: ["/virtual/spec/initial.md"],
    });
    assert.notEqual(first, pending.get(1));
    assert.equal(
      pending.has(1),
      true,
      "a first-entry short circuit must retain the second entry's delta",
    );

    const next = {
      changed: ["/virtual/src/next.ts"],
      external: ["/virtual/spec/next.md"],
    };
    bufferResidentCheckEntryRequests(pending, checks, next);
    assert.deepEqual(takeResidentCheckEntryRequest(pending, 0), next);
    assert.deepEqual(takeResidentCheckEntryRequest(pending, 1), {
      changed: [...initial.changed, ...next.changed],
      external: [...initial.external, ...next.external],
    });
    assert.equal(pending.size, 0);
    assert.throws(
      () => takeResidentCheckEntryRequest(pending, 1),
      /entry 1 has no buffered request/,
    );
    bufferResidentCheckEntryRequests(pending, checks, {
      changed: ["/virtual/src/once.ts"],
      invalidate: true,
    });
    bufferResidentCheckEntryRequests(pending, checks, {
      changed: ["/virtual/src/once.ts"],
      invalidate: false,
    });
    assert.deepEqual(
      takeResidentCheckEntryRequest(pending, 0),
      {
        changed: ["/virtual/src/once.ts"],
        invalidate: true,
      },
      "duplicate paths collapse and prior invalidation remains sticky",
    );
    assert.deepEqual(takeResidentCheckEntryRequest(pending, 1), {
      changed: ["/virtual/src/once.ts"],
      invalidate: true,
    });
    const certified = {
      changed: ["/virtual/src/a.ts"],
      complete: true as const,
    };
    bufferResidentCheckEntryRequests(pending, checks, certified);
    assert.deepEqual(takeResidentCheckEntryRequest(pending, 0), certified);
    bufferResidentCheckEntryRequests(pending, checks, certified);
    assert.deepEqual(takeResidentCheckEntryRequest(pending, 1), certified);
    bufferResidentCheckEntryRequests(pending, checks, {
      changed: ["/virtual/src/a.ts"],
    });
    assert.deepEqual(
      [0, 1].map((entry) => takeResidentCheckEntryRequest(pending, entry)),
      [{ changed: ["/virtual/src/a.ts"] }, { changed: ["/virtual/src/a.ts"] }],
      "one uncertified request leaves the merged request uncertified",
    );
    const isolated: Parameters<typeof bufferResidentCheckEntryRequests>[0] =
      new Map();
    bufferResidentCheckEntryRequests(
      isolated,
      [
        { entryIndex: 0, key: undefined },
        { entryIndex: 1, key: "resident" },
      ],
      {},
    );
    assert.deepEqual([...isolated.keys()], [1]);
    assert.deepEqual(takeResidentCheckEntryRequest(isolated, 1), {});
    assert.equal(isolated.size, 0);
  };
