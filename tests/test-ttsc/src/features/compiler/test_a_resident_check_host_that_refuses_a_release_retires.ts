import assert from "node:assert/strict";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";

/**
 * Verifies a resident host that refuses to release one of its projects retires,
 * and that the release waits for its end.
 *
 * Such a host may still hold the project it was told to forget. A pool that
 * kept it would send the next project to a host whose state nobody knows.
 *
 * 1. Lease two projects of one host, and release one while the host refuses.
 *    Require the one release request, and that the close settles only after the
 *    host has ended.
 * 2. Lease the released project again: a new host starts, although the other
 *    project never gave up the first one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pool runs over hosts the case supplies; their requests, their end and the number of starts are observed.
 * @evidence contracts/testing.md#independent-expectations The request and the number of starts are literals. The host ends one turn after it is told to, so a release that does not wait finds it alive.
 * @evidence contracts/testing.md#distinguishing-cases The second lease keeps the last release out of this case, which would retire the host anyway. A release that the host accepts belongs to the unit of the shared process.
 * @evidence contracts/testing.md#execution-ownership The hosts are objects of this case. No process and no thread starts.
 */
export async function test_a_resident_check_host_that_refuses_a_release_retires(): Promise<void> {
  const started: RefusingHost[] = [];
  const pool = new ResidentCheckProcessPool(() => {
    started.push(new RefusingHost());
    return started.at(-1)!;
  });
  const options: ResidentCheckProcessOptions = {
    args: ["check-serve"],
    binary: "lint",
    cwd: "/x",
    env: {},
  };

  // 1. The refusal ends the host.
  const left = pool.acquire("shared", options, ["--cwd", "a"])!;
  assert.ok(pool.acquire("shared", options, ["--cwd", "b"]));
  assert.equal(started.length, 1, "both projects share one host");
  const [shared] = started as [RefusingHost];
  await left.close();
  assert.deepEqual(shared.requests, [
    { project: ["--cwd", "a"], release: true },
  ]);
  assert.equal(shared.ended, true, "the release waited for the end");

  // 2. Nobody is sent to it any more.
  assert.ok(pool.acquire("shared", options, ["--cwd", "a"]));
  assert.equal(started.length, 2, "the next project gets a new host");
  await pool.close();
}

/** A host without a process that refuses every request. */
class RefusingHost implements ResidentCheckProcessPool.Process {
  public ended = false;
  public readonly requests: ResidentCheckRequest[] = [];
  private readonly exited = Promise.withResolvers<void>();

  public request(
    payload: ResidentCheckRequest,
  ): ReturnType<ResidentCheckProcessPool.Process["request"]> {
    this.requests.push(payload);
    return Promise.reject(new Error("transport lost"));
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
    this.dispose();
    await this.exited.promise;
  }
}
