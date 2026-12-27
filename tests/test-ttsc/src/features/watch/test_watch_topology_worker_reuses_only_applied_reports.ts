import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { MessagePort } from "node:worker_threads";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyWorker";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a worker skips only comparisons its current listing proves (#3529).
 *
 * 1. Deliver a report, then count path reads on its reuse marker.
 * 2. Discard a different report and apply its marker at the current revision.
 * 3. List independently, then restore the report from another marker.
 *
 * @evidence contracts/testing.md#behavioral-verification The worker dispatcher invokes WatchTopology. Count indexed reads on the worker's arrays and check actual membership after every request.
 * @evidence contracts/testing.md#independent-expectations The supplied revision, two disjoint reports and an independent listing fix which source must be watched. Only repeated applied spellings need no inspection.
 * @evidence contracts/testing.md#distinguishing-cases A received report can be discarded. An applied report can be displaced by a listing. An equal replacement can establish a new identity.
 * @evidence contracts/testing.md#execution-ownership This unit owns the dispatcher input, temporary files, recorded watches and listing. Port transport and mutable direct calls have separate tests.
 */
export async function test_watch_topology_worker_reuses_only_applied_reports(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-applied-"));
  const tsconfig = path.join(root, "tsconfig.json");
  const main = path.join(root, "main.ts");
  const next = path.join(root, "next.ts");
  fs.writeFileSync(tsconfig, '{"files":[]}');
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(next, "export {};");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, projectRoot: root, files: [], tsconfig },
    {
      onError: (_, error) => {
        throw error;
      },
      onInputChange: () => assert.fail("unexpected edit"),
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    undefined,
    () => [main],
    undefined,
    undefined,
    undefined,
    undefined,
    { platform: "linux", streams: () => true },
  );
  const port = Object.assign(new EventEmitter(), {
    postMessage(reply: WatchTopologyWorkerProtocol.Reply): void {
      port.emit("reply", reply);
    },
  });
  serveWatchTopologyWorker(
    topology,
    port as unknown as MessagePort,
    () => ({ revision: 2, since: Number.MAX_SAFE_INTEGER }),
    () => undefined,
    () => undefined,
  );
  let reads = 0;
  const report = (file: string) =>
    new Proxy([file.split(path.sep).join("/")], {
      get(target, key, receiver) {
        if (key === "0") ++reads;
        return Reflect.get(target, key, receiver);
      },
    });
  let id = 0;
  const send = async (
    expected: string,
    programFiles?: readonly string[] | "unchanged",
    expectedMembershipRevision = 2,
  ) => {
    reads = 0;
    const answer = once(port, "reply");
    port.emit("message", {
      id: ++id,
      method: "refresh",
      notify: false,
      expectedMembershipRevision,
      programFiles,
    } satisfies WatchTopologyWorkerProtocol.Request);
    // No watch of this topology ever failed. A discarded report runs no refresh,
    // and the watches of the one before it still stand.
    assert.deepEqual(await answer, [{ covered: true, id, ok: true }]);
    await topology.whenIdle();
    assert.deepEqual(
      new Set(topology["files"].values()),
      new Set([tsconfig, expected]),
    );
  };
  const repeat = async (expected: string) => {
    await send(expected, "unchanged");
    assert.equal(reads, 0, "rescanned an applied worker report");
  };
  try {
    await send(main, report(main));
    assert.ok(reads > 0);
    await repeat(main);
    await send(main, report(main));
    await repeat(main);
    await send(main, report(next), 1);
    assert.equal(reads, 0);
    await send(next, "unchanged");
    await repeat(next);
    await send(main);
    await send(next, "unchanged");
    await repeat(next);
  } finally {
    port.emit("close");
  }
}
