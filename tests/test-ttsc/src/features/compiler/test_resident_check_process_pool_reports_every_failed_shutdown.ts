import assert from "node:assert/strict";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";

/**
 * Verifies the pool of resident hosts closes each host although another one
 * failed to close, and reports all failures.
 *
 * A watch ends with this call. A pool that stops at the first failure leaves
 * the other hosts running, and one that swallows it hides a crash.
 *
 * 1. Close a pool of three hosts, two of which fail. Require three closes, one
 *    error that holds both reasons, and an empty pool afterwards.
 * 2. Release one of two projects of a host that refuses the release. Require the
 *    host to retire, the release to wait for its end, and a new host next.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pool runs over hosts the case supplies; their closes and the pool's errors are observed.
 * @evidence contracts/testing.md#independent-expectations The two errors are created by the case and compared by identity and order.
 * @evidence contracts/testing.md#distinguishing-cases A healthy host lies between the failing ones, and a second close of the pool succeeds.
 * @evidence contracts/testing.md#execution-ownership The hosts are objects of this case. No process and no thread starts.
 */
export async function test_resident_check_process_pool_reports_every_failed_shutdown(): Promise<void> {
  const started: Host[] = [];
  const pool = new ResidentCheckProcessPool(() => {
    started.push(new Host());
    return started.at(-1)!;
  });
  const options: ResidentCheckProcessOptions = {
    args: ["check-serve"],
    binary: "lint",
    cwd: "/x",
    env: {},
  };

  // 1. Every host is closed, whatever the others do.
  for (const key of ["first", "second", "third"])
    assert.ok(pool.acquire(key, options, ["--cwd", key]));
  const failures = [new Error("panic: one"), new Error("panic: three")];
  started[0]!.failure = failures[0];
  started[2]!.failure = failures[1];
  await assert.rejects(pool.close(), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "ttsc: resident check pool shutdown failed");
    assert.deepEqual(error.errors, failures);
    assert.ok(error.errors.every((each, index) => each === failures[index]));
    return true;
  });
  assert.deepEqual(
    started.map(({ closed }) => closed),
    [1, 1, 1],
  );
  await pool.close();
  assert.deepEqual(
    started.map(({ closed }) => closed),
    [1, 1, 1],
    "a closed pool holds no host",
  );

  // 2. A host that refuses a release serves nobody any more.
  const left = pool.acquire("shared", options, ["--cwd", "a"])!;
  assert.ok(pool.acquire("shared", options, ["--cwd", "b"]));
  const shared = started[3]!;
  shared.refusal = new Error("transport lost");
  await left.close();
  assert.deepEqual(shared.requests, [
    { project: ["--cwd", "a"], release: true },
  ]);
  assert.equal(shared.ended, true, "the release waited for the end");
  assert.ok(pool.acquire("shared", options, ["--cwd", "a"]));
  assert.equal(started.length, 5, "the next project gets a new host");
  await pool.close();
}

/** A host without a process. */
class Host implements ResidentCheckProcessPool.Process {
  public closed = 0;
  public ended = false;
  public failure: Error | undefined;
  public refusal: Error | undefined;
  public readonly requests: ResidentCheckRequest[] = [];
  private readonly exited = Promise.withResolvers<void>();

  public request(
    payload: ResidentCheckRequest,
  ): ReturnType<ResidentCheckProcessPool.Process["request"]> {
    this.requests.push(payload);
    return Promise.reject(this.refusal ?? new Error("nothing is checked"));
  }

  public dispose(): void {
    setImmediate(() => {
      this.ended = true;
      this.exited.resolve();
    });
  }

  public waitForExit(): Promise<void> {
    return this.exited.promise;
  }

  public async close(): Promise<void> {
    ++this.closed;
    this.dispose();
    await this.exited.promise;
    if (this.failure !== undefined) throw this.failure;
  }
}
