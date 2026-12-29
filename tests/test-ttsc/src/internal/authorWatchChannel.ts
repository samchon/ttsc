import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { MessagePort } from "node:worker_threads";

import { serializeCompilerError } from "../../../../packages/ttsc/src/internal/serializeCompilerError";
import { AsyncWatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";

/**
 * The launcher's real end of a watch channel, whose worker is authored.
 *
 * A callback that the case does not supply fails it, so nothing is told
 * unnoticed.
 */
export function openWatchClient(
  callbacks: Partial<WatchTopologyWorkerProtocol.Callbacks> = {},
  options: WatchTopologyWorkerProtocol.Options = { cwd: "/", files: [] },
) {
  const failures: unknown[] = [];
  let worker!: AuthoredWatchWorker;
  const topology = new AsyncWatchTopology(
    options,
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => failures.push(error),
      onInputChange: () => assert.fail("nothing changed"),
      onTopologyChange: () => assert.fail("nothing changed"),
      ...callbacks,
    },
    (selected) =>
      (worker = new AuthoredWatchWorker(
        selected,
      )) as unknown as WatchTopologyWorkerProtocol.Endpoint,
  );
  return { failures, topology, worker };
}

/**
 * The worker's real end of a watch channel, over an authored topology.
 *
 * @param topology The members of the topology that the case calls for.
 * @returns The port, and the callbacks through which the topology tells.
 */
export function openWatchWorker(
  topology: Partial<WatchTopology>,
  options: WatchTopologyWorkerProtocol.Options = { cwd: "/", files: [] },
): {
  port: AuthoredWatchPort;
  tell: ConstructorParameters<typeof WatchTopology>[1];
} {
  const port = new AuthoredWatchPort();
  let tell!: ConstructorParameters<typeof WatchTopology>[1];
  openWatchTopology(
    options,
    port as unknown as MessagePort,
    (selected, callbacks) => {
      assert.equal(selected, options);
      tell = callbacks;
      return topology as WatchTopology;
    },
  );
  return { port, tell };
}

/** Let every settled promise reach its reader. */
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A worker that records its requests and replays authored replies. */
class AuthoredWatchWorker extends EventEmitter {
  /** The requests that were delivered, in order. */
  public readonly posted: WatchTopologyWorkerProtocol.Request[] = [];

  /** What every delivery throws while it is set. */
  public refusal: Error | undefined;

  /** How often the thread was ended by force. */
  public terminated = 0;

  public constructor(
    public readonly options: WatchTopologyWorkerProtocol.Options,
  ) {
    super();
  }

  /** Tell the launcher something. */
  public tell(reply: WatchTopologyWorkerProtocol.Reply): void {
    this.emit("message", reply);
  }

  /** Answer the last request with success. */
  public accept(): void {
    this.tell({ id: this.posted.at(-1)!.id, ok: true });
  }

  /** Answer the last request with a failure. */
  public reject(error: Error): void {
    this.tell({
      error: serializeCompilerError(error),
      id: this.posted.at(-1)!.id,
      ok: false,
    });
  }

  public postMessage(request: WatchTopologyWorkerProtocol.Request): void {
    if (this.refusal !== undefined) throw this.refusal;
    this.posted.push(request);
  }

  public async terminate(): Promise<number> {
    ++this.terminated;
    this.emit("exit", 1);
    return 1;
  }
}

/** The worker's port, which records its replies. */
class AuthoredWatchPort extends EventEmitter {
  /** How often the port was closed. */
  public closed = 0;

  /** The replies and events that were sent, in order. */
  public readonly posted: WatchTopologyWorkerProtocol.Reply[] = [];

  /** Deliver a request of the launcher. */
  public ask(request: WatchTopologyWorkerProtocol.Request): void {
    this.emit("message", request);
  }

  public close(): void {
    ++this.closed;
  }

  public postMessage(reply: WatchTopologyWorkerProtocol.Reply): void {
    this.posted.push(reply);
  }
}
