import { EventEmitter } from "node:events";
import path from "node:path";
import {
  MessageChannel,
  type MessagePort,
  type Worker,
} from "node:worker_threads";

import { startResidentWorker } from "../../../internal/startResidentWorker";
import { HostProcessStart } from "../../../system/process/HostProcessStart";
import { attemptEach } from "../../../system/process/attemptEach";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Let the topologies of many projects share one watch thread (#2309).
 *
 * Each thread loads the topology's modules again and holds them for the
 * session, about 20 MB, so a workspace of delegated projects paid for one per
 * package. A topology here gets a message channel of its own instead of a
 * thread: its options, revision, questions, idle barrier and close stay apart
 * from the others', and its messages keep their order.
 *
 * The thread starts with the first topology and ends with the last one, whose
 * close joins it. A thread that dies reaches every topology on it before any
 * errors from their failure callbacks are rethrown (#3220). The thread uses the
 * launcher's environment plus each topology's own `env` option.
 *
 * @evidence contracts/common.md#principled-implementation One transferred channel per topology keeps the protocol's ordering and correlation, and thread failure or exit is passed to each connection still open.
 * @evidence contracts/common.md#clear-and-simple-design A connection looks like a worker of its own to AsyncWatchTopology, so neither the facade nor the dispatcher knows of sharing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A port that closes without a requested close is left to the thread's own failure report instead of being taken for an orderly end.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cost shared, what stays separate, the thread's lifetime and its environment.
 * @evidence contracts/portability.md#os-neutral-implementation Node's MessageChannel and Worker are used without a native path beyond the packaged entry.
 * @evidence contracts/performance.md#efficient-algorithms Opening sends one message. Each terminal event snapshots the open connections and visits each once, retaining callback failures until delivery finishes.
 * @evidence contracts/performance.md#reuse-equivalent-work The thread and its loaded modules serve every topology open at the same time.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each connection owns one port until it closes, and the last one ends and joins the thread.
 */
export class SharedWatchTopologyThread {
  private thread: Thread | undefined;

  /** The optional factory observes the thread without replacing globals. */
  public constructor(
    private readonly createWorker: () => Worker = () =>
      startResidentWorker(
        path.join(__dirname, `watchTopologyWorker${path.extname(__filename)}`),
        { workerData: HostProcessStart.handOn({}) },
      ),
  ) {}

  /**
   * Open one topology on the thread, for the constructor of AsyncWatchTopology.
   *
   * @evidence contracts/common.md#principled-implementation The port is transferred with the options, so no message of another topology can reach it.
   * @evidence contracts/common.md#clear-and-simple-design One call opens the channel and registers the connection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A thread being retired is never joined by a new topology.
   * @evidence contracts/common.md#meaningful-documentation The summary names the caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method passes options as data.
   * @evidence contracts/performance.md#efficient-algorithms One message carries the cloned options.
   * @evidence contracts/performance.md#reuse-equivalent-work A running thread is reused.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The connection leaves the set when its topology closes.
   */
  public readonly connect = (
    options: WatchTopologyWorkerProtocol.Options,
  ): WatchTopologyWorkerProtocol.Endpoint => {
    const thread = (this.thread ??= this.start());
    const { port1, port2 } = new MessageChannel();
    const release = (forced: boolean): void => {
      if (!thread.connections.delete(connection)) return;
      if (thread.connections.size !== 0) {
        connection.emit("exit", 0);
        return;
      }
      if (this.thread === thread) this.thread = undefined;
      thread.worker.once("exit", (code) => connection.emit("exit", code));
      if (forced) void thread.worker.terminate();
      else
        thread.worker.postMessage({
          retire: true,
        } satisfies WatchTopologyWorkerProtocol.Opening);
    };
    const connection = new Connection(port1, release);
    thread.connections.add(connection);
    try {
      thread.worker.postMessage(
        { options, port: port2 } satisfies WatchTopologyWorkerProtocol.Opening,
        [port2],
      );
    } catch (error) {
      // The caller never received a connection to close (#3122).
      port1.close();
      port2.close();
      release(true);
      throw error;
    }
    return connection;
  };

  private start(): Thread {
    const thread: Thread = {
      connections: new Set(),
      worker: this.createWorker(),
    };
    const retire = (event: "error" | "exit", value: unknown): void => {
      if (this.thread === thread) this.thread = undefined;
      const open = [...thread.connections];
      if (event === "exit") thread.connections.clear();
      attemptEach(open, (connection) => connection.emit(event, value));
    };
    thread.worker.on("error", (error) => retire("error", error));
    thread.worker.once("exit", (code) => retire("exit", code));
    return thread;
  }
}

/** One topology's end of its channel, with the events of a worker. */
class Connection
  extends EventEmitter
  implements WatchTopologyWorkerProtocol.Endpoint
{
  private ending = false;
  private forced = false;

  public constructor(
    private readonly port: MessagePort,
    release: (forced: boolean) => void,
  ) {
    super();
    port.on("message", (reply: WatchTopologyWorkerProtocol.Reply) => {
      // A refused opening ends with the worker closing this port. The
      // client may start shutdown after that close has already arrived.
      if ("event" in reply && reply.event === "failure") this.ending = true;
      this.emit("message", reply);
    });
    // The port of a dead thread closes too, and the thread reports that death.
    port.on("close", () => {
      if (this.ending) release(this.forced);
    });
  }

  public postMessage(request: WatchTopologyWorkerProtocol.Request): void {
    this.port.postMessage(request);
    if (request.method === "close") this.ending = true;
  }

  /** Give the topology up after a failed close. */
  public async terminate(): Promise<void> {
    this.ending = true;
    this.forced = true;
    this.port.close();
  }
}

/** A running thread and the topologies open on it. */
type Thread = { connections: Set<Connection>; worker: Worker };
