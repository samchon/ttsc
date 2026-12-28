import assert from "node:assert/strict";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";

/**
 * Verifies the pool of resident hosts closes each host although another one
 * failed to close, and reports all failures.
 *
 * A watch ends with this call. A pool that stops at the first failure leaves
 * the other hosts running, and one that swallows it hides a crash.
 *
 * 1. Close a pool of three hosts, two of which fail. Require three closes, and a
 *    single error that holds both reasons.
 * 2. Close it again: it holds no host any more, so none is closed twice.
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

  // 2. The pool is empty.
  await pool.close();
  assert.deepEqual(
    started.map(({ closed }) => closed),
    [1, 1, 1],
    "a closed pool holds no host",
  );
}

/** A host without a process. */
class Host implements ResidentCheckProcessPool.Process {
  public closed = 0;
  public failure: Error | undefined;
  private readonly exited = Promise.withResolvers<void>();

  public request(): ReturnType<ResidentCheckProcessPool.Process["request"]> {
    return Promise.reject(new Error("nothing is checked"));
  }

  public dispose(): void {
    this.exited.resolve();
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
