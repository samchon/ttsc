import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

const identity = "a".repeat(32);
const first = "b".repeat(32);
const next = "c".repeat(32);
const last = "d".repeat(32);
const map = {
  version: 3 as const,
  sources: ["main.ts"],
  names: [],
  mappings: "",
};

/**
 * Verifies that a reader outlives a sibling's change of state (#3332).
 *
 * 1. Adopt the same published state on two threads of one process.
 * 2. Age both uses and publish another state without any history allowance.
 * 3. Read the original module and map, then publish a third state and exit.
 * 4. Repeat with forced termination. Prune after each exit.
 *
 * @evidence contracts/testing.md#behavioral-verification Real threads claim one store. The worker defers both payload reads until the main thread has published and pruned.
 * @evidence contracts/testing.md#independent-expectations A zero history budget leaves only the active selections. The authored state and source map determine the delayed reads.
 * @evidence contracts/testing.md#distinguishing-cases An old but active marker survives. Normal exit removes the worker's final publication marker. A forced exit leaves the parent to detect the departed reader.
 * @evidence contracts/testing.md#execution-ownership This unit joins guarded threads in one process and owns a private store for each exit path.
 */
export async function test_shared_compile_isolates_worker_markers(): Promise<void> {
  for (const force of [false, true]) {
    const store = TestProject.tmpdir("ttsc-worker-use-");
    const file = (state: string) => `${identity}-${state}.json`;
    const uses = path.join(store, "uses");
    await publish(store, first);
    await adopt(store);
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { entry: import.meta.url, store },
    });
    try {
      assert.deepEqual(await once(worker, "message"), ["adopted"]);
      const old = new Date(Date.now() - 48 * 3_600_000);
      for (const marker of fs.readdirSync(uses))
        fs.utimesSync(path.join(uses, marker), old, old);
      await publish(store, next);
      assert.ok(
        fs.existsSync(path.join(store, file(first))),
        "switching states evicted another thread's lazy publication",
      );
      if (!force) {
        const ended = once(worker, "exit");
        worker.postMessage("read");
        assert.deepEqual(await ended, [0]);
        assert.ok(fs.existsSync(path.join(store, file(last))));
        assert.equal(fs.readdirSync(uses).length, 1);
      }
    } finally {
      await worker.terminate();
    }
    await publish(store, next);
    assert.deepEqual(
      fs.readdirSync(store).filter((entry) => entry.endsWith(".json")),
      [file(next)],
      "a departed worker kept a publication live",
    );
    assert.equal(fs.readdirSync(uses).length, 1);
    assert.equal(fs.readdirSync(path.join(store, "payloads")).length, 2);
  }
}

async function publish(store: string, state: string): Promise<void> {
  const claim = await claimSharedCompile(store, identity, state, {
    adopt: false,
    limits: { publications: 0, bytes: 0 },
  });
  assert.ok(claim?.kind === "compile");
  try {
    await claim.publish({
      scratchDirectory: store,
      externalInputHashes: {},
      externalInputRealpaths: {},
      result: {
        type: "success",
        typescript: { "main.ts": state },
        sourceMaps: { "main.ts": map },
      },
    });
  } finally {
    claim.release();
  }
}

async function adopt(store: string) {
  const claim = await claimSharedCompile(store, identity, first, {
    adopt: true,
    environment: {},
  });
  if (claim?.kind === "compile") claim.release();
  assert.ok(claim?.kind === "adopt");
  const result = claim.publication.result;
  assert.ok(result.type === "success");
  return result;
}

if (workerData?.entry === import.meta.url) {
  const result = await adopt(workerData.store);
  parentPort!.postMessage("adopted");
  await once(parentPort!, "message");
  assert.equal(result.typescript["main.ts"], first);
  assert.deepEqual(result.sourceMaps?.["main.ts"], map);
  await publish(workerData.store, last);
}
