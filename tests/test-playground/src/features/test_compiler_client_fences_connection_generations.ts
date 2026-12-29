import assert from "node:assert/strict";

import {
  type ICompilerConnector,
  createCompilerClientSession,
} from "../../../../packages/playground/src/react/internal/createCompilerClientSession";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";

interface IGate {
  reject(error: Error): void;
  resolve(): void;
}

interface IRecord {
  closeCount: number;
  id: number;
}

/**
 * Verifies playground compiler client: fences overlapping connection
 * generations.
 *
 * A reset invalidates its generation before awaiting connection settlement. A
 * replacement that resolves or becomes current while that cleanup is pending
 * must remain cached and reachable; otherwise a wasm Worker leaks and a later
 * retry allocates a duplicate connection.
 *
 * 1. Settle replacement B before original A, then settle and reject A in separate
 *    orderings while resets overlap both attempts.
 * 2. Assert each invalidated connector closes exactly once and B remains the
 *    shared cached connection until its own reset.
 * 3. Reset twice concurrently on a settled connection, fail a current boot and
 *    retry it, then reset a connector whose close throws and connect again.
 * 4. Require the time limit of tgrid on every connection, without which a Worker
 *    that never loads leaves the page waiting (#3970).
 *
 * @evidence contracts/testing.md#behavioral-verification createCompilerClientSession connect/reset run against injected fake connectors: replacement promises remain cached after stale settlement/rejection, failed boot and failed close permit retry, and eight allocated connectors each close once with the requested worker URL.
 * @evidence contracts/testing.md#independent-expectations Connector ids 2, 4, 7 and 8, literal eight close counters of one and strict promise identities follow the scripted generation ownership independently of client state. Recorded URLs compare with the authored worker URL.
 * @evidence contracts/testing.md#distinguishing-cases Replacement-first success, stale rejection, concurrent resets, failed-current retry and throwing-close retry contrast generation transitions. Empty reset supplies the no-current control.
 * @evidence contracts/testing.md#execution-ownership Pure unit-layer entry injecting fake ICompilerConnector instances into createCompilerClientSession; zero prototype mutation, zero Workers and zero wasm hosts start.
 */
export const test_compiler_client_fences_connection_generations = async () => {
  const gates: IGate[] = [];
  const records: IRecord[] = [];
  const timeouts = new Set<number | undefined>();
  const urls: string[] = [];
  const throwOnClose = new Set<number>();

  const createConnector = (): ICompilerConnector => {
    const record: IRecord = { closeCount: 0, id: records.length + 1 };
    records.push(record);
    return {
      connect(url, options): Promise<void> {
        urls.push(url);
        timeouts.add(options?.timeout);
        return new Promise<void>((resolve, reject) =>
          gates.push({ resolve, reject }),
        );
      },
      getDriver(): ICompilerService {
        return { connectorId: record.id } as unknown as ICompilerService;
      },
      async close(): Promise<void> {
        record.closeCount++;
        if (throwOnClose.has(record.id)) throw new Error("close failed");
      },
    };
  };

  const waitForGates = async (count: number): Promise<void> => {
    for (let attempt = 0; attempt < 20 && gates.length < count; attempt++)
      await Promise.resolve();
    assert.equal(gates.length, count, `expected ${count} controlled connects`);
  };

  // B settles before A. A is only ever owned by the reset that invalidated it.
  const firstClient = createCompilerClientSession(createConnector, "worker.js");
  const a = firstClient.connect();
  await waitForGates(1);
  const resetA = firstClient.reset();
  const b = firstClient.connect();
  await waitForGates(2);
  gates[1]!.resolve();
  const bDriver = await b;
  gates[0]!.resolve();
  await Promise.all([a, resetA]);
  const cachedB = firstClient.connect();
  assert.strictEqual(cachedB, b, "B must remain the cached generation");
  await firstClient.reset();

  // A rejects only after B has been returned. Its rejection must not clear B.
  const secondClient = createCompilerClientSession(
    createConnector,
    "worker.js",
  );
  const rejectionStart = gates.length;
  const rejectedA = secondClient.connect().catch((error: unknown) => error);
  await waitForGates(rejectionStart + 1);
  const resetRejectedA = secondClient.reset();
  const secondB = secondClient.connect();
  await waitForGates(rejectionStart + 2);
  gates[rejectionStart + 1]!.resolve();
  const secondBDriver = await secondB;
  gates[rejectionStart]!.reject(new Error("boot failed"));
  await rejectedA;
  await resetRejectedA;
  assert.strictEqual(
    secondClient.connect(),
    secondB,
    "a stale rejection must not discard B's cache",
  );
  await secondClient.reset();

  // Concurrent resets share the invalidated generation instead of double-close.
  const concurrentClient = createCompilerClientSession(
    createConnector,
    "worker.js",
  );
  const concurrentStart = gates.length;
  const connection = concurrentClient.connect();
  await waitForGates(concurrentStart + 1);
  gates[concurrentStart]!.resolve();
  await connection;
  await Promise.all([concurrentClient.reset(), concurrentClient.reset()]);

  // A failed current generation clears the cache and closes its connector, so
  // retry remains possible without orphaning the failed Worker. reset() also
  // continues through a close failure.
  const retryClient = createCompilerClientSession(createConnector, "worker.js");
  await retryClient.reset();
  const failureStart = gates.length;
  const failed = retryClient.connect();
  await waitForGates(failureStart + 1);
  gates[failureStart]!.reject(new Error("normal boot failure"));
  await assert.rejects(failed, /normal boot failure/);
  const retried = retryClient.connect();
  await waitForGates(failureStart + 2);
  gates[failureStart + 1]!.resolve();
  const retryDriver = await retried;
  assert.ok(
    "connectorId" in retryDriver && typeof retryDriver.connectorId === "number",
    "the controlled driver must expose its numeric connector marker",
  );
  throwOnClose.add(retryDriver.connectorId);
  await retryClient.reset();
  const afterCloseFailure = retryClient.connect();
  await waitForGates(8);
  gates[7]!.resolve();
  assert.deepEqual(await afterCloseFailure, { connectorId: 8 });
  assert.strictEqual(retryClient.connect(), afterCloseFailure);
  await retryClient.reset();
  assert.deepEqual(urls, Array(8).fill("worker.js"));
  assert.deepEqual(
    [...timeouts],
    [60_000],
    "a Worker that never answers must fail its connection",
  );

  const counts = records.map((record) => record.closeCount);
  assert.deepEqual(
    counts,
    [1, 1, 1, 1, 1, 1, 1, 1],
    "each allocated connector must remain reachable until one close",
  );
  assert.deepEqual(bDriver, { connectorId: 2 });
  assert.deepEqual(secondBDriver, { connectorId: 4 });
  assert.deepEqual(retryDriver, { connectorId: 7 });
};
