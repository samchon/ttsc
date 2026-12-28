import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { ExitRemoval } from "../../../../../packages/unplugin/src/core/transform/utils/ExitRemoval";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies the end of a worker thread leaves the watch probes of its process,
 * and that the end of the process removes them.
 *
 * All threads of a process share one probe directory. A bundler that ended one
 * worker removed it under the watches of the others (samchon/ttsc#3932).
 *
 * 1. Let a worker open a probing watch and write a probe, and wait for its end.
 * 2. Assert the probe is still there, and that a watch of this thread uses its
 *    directory.
 * 3. Register directories for a main thread and for a worker, and play the exit of
 *    each.
 *
 * @evidence contracts/testing.md#behavioral-verification A real worker opens a real brokered watch and ends, and the test reads the probe that it left. The production registry removes real directories.
 * @evidence contracts/testing.md#independent-expectations Node runs the `exit` listeners of a worker when its thread ends, so only the main thread speaks for the process. The probe is written by the test.
 * @evidence contracts/testing.md#distinguishing-cases The same registrations end under a main thread and under a worker. A removal that throws comes before one that has to succeed, and a directory registered twice is removed once.
 * @evidence contracts/testing.md#execution-ownership One unit with one thread of this process and a temporary project. The watch process is supplied, and its holder is restored.
 */
export async function test_the_end_of_a_worker_keeps_the_probes_of_its_process(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-exit-probe-"));

  await ledger.rowAsync("the end of a worker", async () => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { entry: import.meta.url, root },
    });
    try {
      const ended = once(worker, "exit");
      const [directory] = (await once(worker, "message")) as [string];
      assert.deepEqual(await ended, [0]);
      assert.deepEqual(fs.readdirSync(directory), ["probe"]);
      assert.equal(probeDirectoryOf(root), directory);
    } finally {
      await worker.terminate();
    }
  });

  for (const main of [true, false])
    ledger.row(main ? "the main thread" : "a worker thread", () => {
      const listeners: (() => void)[] = [];
      const register = ExitRemoval.open({
        main,
        onExit: (listener) => void listeners.push(listener),
      });
      const folder = path.join(root, `main-${main}`);
      const [refused, tree] = ["refused", "tree"].map((name) =>
        path.join(folder, name),
      ) as [string, string];
      for (const directory of [refused, tree])
        fs.mkdirSync(path.join(directory, "nested"), { recursive: true });
      const removals: string[] = [];
      const refuse = (directory: string): void => {
        removals.push(directory);
        throw new Error("the removal is refused");
      };
      register(refused, refuse);
      register(refused, refuse);
      register(tree);
      assert.deepEqual(fs.readdirSync(folder).sort(), ["refused", "tree"]);
      assert.equal(listeners.length, main ? 1 : 0);
      for (const listener of listeners) listener();
      assert.deepEqual(removals, main ? [refused] : []);
      assert.deepEqual(
        fs.readdirSync(folder).sort(),
        main ? ["refused"] : ["refused", "tree"],
      );
    });
  ledger.throwIfFailed("the removal of a directory of the process");
}

/** Open a probing watch over a supplied process, and read where it probes. */
function probeDirectoryOf(root: string): string {
  const previous = WATCH_BROKER.current;
  WATCH_BROKER.current = undefined;
  try {
    const sent: { locations?: { probe?: { directory: string } }[] }[] = [];
    const processes = supplyHelperProcess();
    getWatchBroker({
      execPath: "/supplied/node",
      fseventsBinding: () => "/supplied/fsevents.js",
      platform: "darwin",
      resolveBinary: () => null,
      spawn: processes.spawn,
      warnMissingBinding: () => assert.fail("the binding is supplied"),
    });
    Object.assign(processes.children[0]!, {
      connected: true,
      disconnect: () => undefined,
      send: (message: (typeof sent)[number]) => {
        sent.push(message);
        return true;
      },
    });
    openBrokeredWatch([{ directory: root }], {
      allEvents: true,
      drains: true,
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      probeRoot: root,
      sink: {
        event: () => undefined,
        failed: () => undefined,
        gap: () => undefined,
        unattributed: () => undefined,
        unproven: () => undefined,
      },
    }).close();
    const probe = sent[0]?.locations?.[0]?.probe;
    assert.ok(probe !== undefined, "the watch names a probe");
    return probe.directory;
  } finally {
    WATCH_BROKER.current = previous;
  }
}

if (workerData?.entry === import.meta.url) {
  const directory = probeDirectoryOf(workerData.root);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "probe"), "");
  parentPort!.postMessage(directory);
}
