import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that history pays once for each payload beyond live states (#3240).
 *
 * 1. Publish two states sharing texts and maps, then a larger live state.
 * 2. Allow the exact additional bytes and one byte less in separate stores.
 * 3. Pin five states, then release all but the oldest and the latest.
 * 4. Release the oldest under a zero budget.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store publishes, prunes and adopts the surviving modules and maps.
 * @evidence contracts/testing.md#independent-expectations Actual manifest lengths and authored UTF-8 payload bytes give the incremental storage cost. Past timestamps establish recency.
 * @evidence contracts/testing.md#distinguishing-cases Equal texts, a map also stored as text and a payload still live count differently from distinct extra bytes. A live marker protects an old state from both limits.
 * @evidence contracts/testing.md#execution-ownership Direct claims in temporary stores use authored publications and a marker from another process table. No worker or compiler runs.
 */
export async function test_shared_compile_store_charges_only_unpinned_content(): Promise<void> {
  const identity = "a".repeat(32);
  const state = (index: number) => String(index).repeat(32);
  const name = (index: number) => `${identity}-${state(index)}`;
  const file = (store: string, index: number) =>
    path.join(store, `${name(index)}.json`);
  const publish = async (
    store: string,
    index: number,
    result: TtscSharedCompilePublication["result"],
    bytes = 256 * 1024,
  ) => {
    const claim = await claimSharedCompile(store, identity, state(index), {
      adopt: false,
      limits: { bytes },
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish({
        result,
        externalInputHashes: {},
        externalInputRealpaths: {},
        scratchDirectory: store,
      });
    } finally {
      claim.release();
    }
    const time = new Date(Date.now() - (10 - index) * 60_000);
    fs.utimesSync(file(store, index), time, time);
  };

  const text = "λ".repeat(1024);
  const shared = "export {};";
  const map = {
    version: 3 as const,
    sources: ["a.ts"],
    names: [],
    mappings: "AAAA",
  };
  const encoded = JSON.stringify(map);
  for (const short of [0, 1]) {
    const store = TestProject.tmpdir("ttsc-history-bytes-");
    await publish(store, 1, {
      type: "success",
      typescript: { "a.ts": text, "b.ts": shared },
    });
    await publish(store, 2, {
      type: "success",
      typescript: { "a.ts": text, "b.ts": text, "c.ts": encoded },
      sourceMaps: { "a.ts": map, "b.ts": map },
    });
    const bytes =
      fs.statSync(file(store, 1)).size +
      fs.statSync(file(store, 2)).size +
      Buffer.byteLength(text) +
      Buffer.byteLength(encoded);
    await publish(
      store,
      3,
      {
        type: "success",
        typescript: { "a.ts": "x".repeat(8192), "b.ts": shared },
      },
      bytes - short,
    );
    assert.ok(
      fs.existsSync(file(store, 2)),
      "the exact history budget lost a shared payload",
    );
    assert.equal(fs.existsSync(file(store, 1)), short === 0);
    const adopted = await claimSharedCompile(store, identity, state(2), {
      adopt: true,
      environment: {},
    });
    if (adopted?.kind === "compile") adopted.release();
    assert.ok(adopted?.kind === "adopt");
    const { result } = adopted.publication;
    assert.ok(result.type === "success");
    assert.equal(result.typescript["b.ts"], text);
    assert.deepEqual(result.sourceMaps?.["a.ts"], map);
  }

  const store = TestProject.tmpdir("ttsc-history-markers-");
  const empty = { type: "success" as const, typescript: {} };
  const marker = (index: number) => {
    const other = ProcessOwner.format({
      hostname: "elsewhere",
      pid: 123 + index,
      scope: "another table",
    });
    return path.join(store, "uses", `${name(index)}.${other}`);
  };
  for (let index = 1; index <= 4; index++) {
    await publish(store, index, empty);
    fs.writeFileSync(marker(index), "");
  }
  const survivors = () =>
    [1, 2, 3, 4, 5].filter((index) => fs.existsSync(file(store, index)));
  await publish(store, 5, empty);
  assert.deepEqual(survivors(), [1, 2, 3, 4, 5]);
  for (const index of [2, 3, 4]) fs.unlinkSync(marker(index));
  await publish(store, 5, empty);
  assert.deepEqual(survivors(), [1, 3, 4, 5]);
  await publish(store, 5, empty, 0);
  assert.deepEqual(survivors(), [1, 5]);
  fs.unlinkSync(marker(1));
  await publish(store, 5, empty, 0);
  assert.deepEqual(survivors(), [5]);
}
