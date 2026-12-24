import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { SharedWatchTopologyThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/SharedWatchTopologyThread";
import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyWorker";

/**
 * Verifies the topologies of many projects share one watch thread while each
 * keeps its own operations, revision and close, and that the thread's death
 * reaches them all (samchon/ttsc#2309).
 *
 * Each delegated project of a workspace started a thread of its own, about 20
 * MB each, because the protocol could not address one of several topologies.
 *
 * 1. Open three topologies: one thread starts, each refresh reaches its own
 *    topology, and a revision one of them reports moves it alone.
 * 2. Close them one by one: the others keep answering, and the thread retires with
 *    the last one.
 * 3. Open two more: a second thread starts. Let one fail to open: it alone fails.
 *    Let the thread die: the other one fails too, once, and both closes
 *    reject.
 *
 * @evidence contracts/testing.md#behavioral-verification The real facade, connections and dispatcher exchange messages over real ports; threads started, operations received and failures reported are observed.
 * @evidence contracts/testing.md#independent-expectations One thread for three topologies and the independence of each follow from the required behavior, and every operation is told apart by the directory the case gave it.
 * @evidence contracts/testing.md#distinguishing-cases An early close, the last close, a topology that cannot open and a dying thread are separate steps.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the thread's far end in process, so no thread, watcher or compiler starts.
 */
export async function test_watch_topology_worker_is_shared_by_many_topologies(): Promise<void> {
  const threads: ServingThread[] = [];
  const shared = new SharedWatchTopologyThread(() => {
    const thread = new ServingThread();
    threads.push(thread);
    return thread as unknown as Worker;
  });
  const failures: string[] = [];
  const open = (cwd: string) =>
    new AsyncWatchTopology(
      { cwd, files: [] },
      {
        onError: (_location, error) => {
          throw error;
        },
        onFailure: (error) => failures.push(`${cwd}: ${message(error)}`),
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
      },
      shared.connect,
    );

  // 1. One thread, three owners.
  const [a, b, c] = [open("a"), open("b"), open("c")];
  await Promise.all([a.refresh(false), b.refresh(true), c.refresh(false)]);
  assert.equal(threads.length, 1, "three topologies share one thread");
  const [first] = threads as [ServingThread];
  assert.deepEqual(first.calls.sort(), [
    "a refresh false",
    "b refresh true",
    "c refresh false",
  ]);
  first.ports.get("b")!.postMessage({
    event: "topology",
    membershipRevision: 3,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  await Promise.all([a.whenIdle(), b.whenIdle()]);
  assert.deepEqual(
    [a.membershipRevision, b.membershipRevision],
    [0, 3],
    "a revision belongs to one topology",
  );

  // 2. Each close is its own.
  first.calls.length = 0;
  await a.close();
  await b.refresh(false);
  await b.close();
  await c.refresh(false);
  assert.equal(first.retired, 0, "the thread stays for the last topology");
  await c.close();
  assert.equal(first.retired, 1, "the last close retires the thread");
  assert.deepEqual(first.calls, [
    "a close",
    "b refresh false",
    "b close",
    "c refresh false",
    "c close",
  ]);
  assert.deepEqual(failures, [], "an orderly end is no failure");

  // 3. Failures.
  const [d, broken] = [open("d"), open("broken")];
  await d.refresh(false);
  assert.equal(threads.length, 2, "a retired thread is not joined again");
  await assert.rejects(broken.refresh(false), /cannot open/);
  await d.refresh(false);
  assert.deepEqual(failures, ["broken: cannot open"]);
  const waiting = assert.rejects(d.refresh(false), /thread died/);
  threads[1]!.emit("error", new Error("thread died"));
  await waiting;
  assert.deepEqual(failures, ["broken: cannot open", "d: thread died"]);
  await assert.rejects(broken.close(), /cannot open/);
  await assert.rejects(d.close(), /thread died/);
}

/** The far end of a thread, serving recording topologies in this process. */
class ServingThread extends EventEmitter {
  public readonly calls: string[] = [];
  public readonly ports = new Map<
    string,
    Extract<WatchTopologyWorkerProtocol.Opening, { port: unknown }>["port"]
  >();
  public retired = 0;

  public postMessage(opening: WatchTopologyWorkerProtocol.Opening): void {
    if ("retire" in opening) {
      ++this.retired;
      setImmediate(() => this.emit("exit", 0));
      return;
    }
    const { options, port } = opening;
    const name = options.cwd;
    this.ports.set(name, port);
    if (name === "broken") {
      port.postMessage({
        event: "failure",
        error: new Error("cannot open"),
      } satisfies WatchTopologyWorkerProtocol.Reply);
      return;
    }
    serveWatchTopologyWorker(
      {
        close: () => this.calls.push(`${name} close`),
        refresh: (notify: boolean) =>
          this.calls.push(`${name} refresh ${notify}`),
        whenIdle: async () => undefined,
      } as unknown as WatchTopology,
      port,
      () => ({ revision: 0, since: 0 }),
      () => undefined,
      () => undefined,
    );
  }

  public async terminate(): Promise<number> {
    setImmediate(() => this.emit("exit", 1));
    return 1;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
