import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { MessagePort } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the worker starts the launcher's delay immediately and groups the
 * remaining compiler edits without changing their order (#3304).
 *
 * 1. Edit one and then ten files. Count messages before the delivery reply.
 * 2. Interrupt groups with diagnostics and a change of revision.
 * 3. Throw from a listener and check that the remaining paths still arrive.
 *
 * @evidence contracts/testing.md#behavioral-verification The topology decides recorded directory events. The worker and launcher exchange cloned messages through in-process endpoints.
 * @evidence contracts/testing.md#independent-expectations The first path starts the delay. The remaining consecutive paths need only one more message. Authored order and config changes determine each callback and revision.
 * @evidence contracts/testing.md#distinguishing-cases A single edit needs no trailing message. A burst must reach the launcher before the barrier. Intervening events split the burst and a failing consumer cannot hide later paths.
 * @evidence contracts/testing.md#execution-ownership This unit supplies compiler membership and watch handles. It starts no native subscription, thread or compiler.
 */
export async function test_watch_topology_worker_groups_compiler_edits(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-edit-port-"));
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, '{"compilerOptions":{"noEmit":true}}');
  const files = Array.from({ length: 10 }, (_, i) =>
    path.join(root, `${i}.ts`),
  );
  for (const file of files) fs.writeFileSync(file, "export default 0;");
  const recorded = recordWatchers(watchDirectoryThroughFsWatch);
  const sent: string[] = [];
  const received: unknown[] = [];
  const worker = new EventEmitter();
  const port = Object.assign(new EventEmitter(), {
    close: () => worker.emit("exit", 0),
    postMessage: (reply: WatchTopologyWorkerProtocol.Reply) => {
      sent.push("event" in reply ? reply.event : "reply");
      worker.emit("message", structuredClone(reply));
    },
  });
  let tell!: ConstructorParameters<typeof WatchTopology>[1];
  const refused = new Error("refused edit");
  const client: AsyncWatchTopology = new AsyncWatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onDebug: (text) => received.push(text),
      onError: (_location, error) => received.push((error as Error).message),
      onFailure: (error) => {
        throw error;
      },
      onInputChange: (change) => {
        received.push([change.kind, change.path, client.membershipRevision]);
        if (change.path === "refused") throw refused;
      },
      onTopologyChange: () => received.push("topology"),
    },
    (options) => {
      openWatchTopology(
        options,
        port as unknown as MessagePort,
        (selected, callbacks) => {
          tell = callbacks;
          return new WatchTopology(
            selected,
            callbacks,
            recorded.openDirectoryWatch,
            recorded.openFileWatch,
            fs.readdirSync,
            () => files,
          );
        },
      );
      return Object.assign(worker, {
        postMessage: (request: WatchTopologyWorkerProtocol.Request) =>
          port.emit("message", structuredClone(request)),
        terminate: async () => worker.emit("exit", 1),
      });
    },
  );
  try {
    await client.refresh(false);
    await client.whenIdle();
    const revision = client.membershipRevision;
    for (const count of [1, 10]) {
      sent.length = received.length = 0;
      const edited = files.slice(0, count);
      for (const file of edited) {
        fs.writeFileSync(file, `export default ${count};`);
        deliverWatchEvent(recorded.watchers, file, "change");
      }
      await client.flushNotifications();
      assert.deepEqual(
        sent,
        count === 1 ? ["input", "reply"] : ["input", "edits", "reply"],
        "worker posted a message for every compiler edit",
      );
      assert.deepEqual(
        received,
        edited.map((file) => ["compiler", file, revision]),
      );
    }

    const edit = (file: string): void =>
      tell.onInputChange({ kind: "compiler", path: file });
    sent.length = received.length = 0;
    const finish = tell.beginNotificationBatch!();
    edit("a");
    assert.deepEqual(sent, ["input"], "first edit waited for the burst");
    edit("b");
    tell.onDebug!("trace");
    edit("c");
    edit("d");
    tell.onError("d", new Error("lost"));
    edit("e");
    edit("f");
    tell.onInputChange({ kind: "config", path: tsconfig });
    edit("g");
    edit("h");
    tell.onTopologyChange();
    finish();
    assert.deepEqual(received, [
      ["compiler", "a", revision],
      ["compiler", "b", revision],
      "trace",
      ["compiler", "c", revision],
      ["compiler", "d", revision],
      "lost",
      ["compiler", "e", revision],
      ["compiler", "f", revision],
      ["config", tsconfig, revision + 1],
      ["compiler", "g", revision + 1],
      ["compiler", "h", revision + 1],
      "topology",
    ]);

    sent.length = received.length = 0;
    const paths = Array.from({ length: 1_000 }, (_, i) => String(i));
    const flush = tell.beginNotificationBatch!();
    for (const file of paths) edit(file);
    flush();
    assert.deepEqual(sent, ["input", "edits"]);
    assert.deepEqual(
      received,
      paths.map((file) => ["compiler", file, revision + 2]),
    );

    received.length = 0;
    const end = tell.beginNotificationBatch!();
    edit("first");
    edit("refused");
    edit("last");
    assert.throws(end, (error) => error === refused);
    edit("outside");
    assert.deepEqual(
      received,
      ["first", "refused", "last", "outside"].map((file) => [
        "compiler",
        file,
        revision + 2,
      ]),
    );
  } finally {
    await client.close();
  }
}
