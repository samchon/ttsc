import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";

/**
 * Verifies that the resident check pool shares one process among the projects
 * of one host and environment, and retires it with its last user or its first
 * failure.
 *
 * A watch used to start one resident process per delegated workspace project,
 * and each process parsed its own copy of the shared sources
 * (samchon/ttsc#2087). The pool's injected spawner records what the leases ask
 * of each process, so these cases observe sharing, release and retirement
 * without a native host.
 *
 * 1. Lease two projects under one key and a third under another environment;
 *    require two processes, one reading of a changing project argument,
 *    project-tagged requests and a refused duplicate. A missing executable has
 *    no key, and nothing is leased without one.
 * 2. Release one of two leases and require a release request while the process
 *    lives on; release the last and require its retirement and a fresh spawn.
 * 3. Fail one lease's request and require the process retired for every lease
 *    without release requests, a fresh spawn after it, and pool close to close
 *    what is still held.
 *
 * @evidence contracts/testing.md#behavioral-verification The cases drive the actual pool through acquire, request, dispose and close, and observe the spawned processes' requests, disposal and close.
 * @evidence contracts/testing.md#independent-expectations Spawn counts, literal request payloads and disposal counts are stated per step, not derived from the pool's own state.
 * @evidence contracts/testing.md#distinguishing-cases Sharing by key, a different environment, a duplicate project, a release with a remaining lease, the last release, a transport failure with a second lease and pool close each produce a different spawn, request or disposal record.
 * @evidence contracts/testing.md#execution-ownership The unit-module executor discovers this unit/compiler export and invokes the source pool with an injected spawner; no process, global replacement or filesystem fixture is created.
 */
export const test_resident_check_process_pool_shares_one_process_among_projects =
  async (): Promise<void> => {
    const spawned: FakeProcess[] = [];
    const pool = new ResidentCheckProcessPool((options) => {
      const process = new FakeProcess(options);
      spawned.push(process);
      return process;
    });
    const env = { PATH: "bin", TTSC_TSGO_ARGS: "[]" };
    const binary = fileURLToPath(import.meta.url);
    const key = ResidentCheckProcessPool.key(binary, "@ttsc/lint", env);
    assert.equal(
      ResidentCheckProcessPool.key(binary, "@ttsc/lint", {
        TTSC_TSGO_ARGS: "[]",
        PATH: "bin",
        UNSET: undefined,
      }),
      key,
    );
    const other = ResidentCheckProcessPool.key(binary, "@ttsc/lint", {
      ...env,
      TTSC_PLUGIN_CONFIG_DIR: "config",
    });
    assert.notEqual(other, key);
    const absent = ResidentCheckProcessPool.key(`${binary}.absent`, "x", env);
    assert.equal(absent, undefined);
    assert.equal(pool.acquire(absent, options("alpha"), []), undefined);
    assert.equal(spawned.length, 0);

    // 1. One process per key; requests name their project.
    const args = ["--cwd", "alpha"];
    let reads = 0;
    Object.defineProperty(args, 1, {
      get: () => (++reads === 1 ? "alpha" : "beta"),
    });
    const alpha = pool.acquire(key, options("alpha"), args)!;
    const beta = pool.acquire(key, options("beta"), ["--cwd", "beta"])!;
    assert.equal(
      pool.acquire(key, options("alpha"), ["--cwd", "alpha"]),
      undefined,
    );
    const gamma = pool.acquire(other, options("gamma"), ["--cwd", "gamma"])!;
    assert.equal(spawned.length, 2);
    assert.equal(spawned[0]!.options.cwd, "alpha");
    assert.equal(spawned[1]!.options.cwd, "gamma");
    await alpha.request({ changed: ["alpha.ts"] });
    assert.deepEqual(
      spawned[0]!.requests[0]!.project,
      ["--cwd", "alpha"],
      "the lease sent a different project",
    );
    await beta.request({});
    assert.deepEqual(spawned[0]!.requests, [
      { changed: ["alpha.ts"], project: ["--cwd", "alpha"] },
      { project: ["--cwd", "beta"] },
    ]);

    // 2. A remaining lease keeps the process; the last one retires it.
    alpha.dispose();
    alpha.dispose();
    await alpha.waitForExit();
    assert.deepEqual(spawned[0]!.requests.at(-1), {
      project: ["--cwd", "alpha"],
      release: true,
    });
    assert.equal(spawned[0]!.disposed, 0);
    await assert.rejects(alpha.request({}), /lease released/);
    const again = pool.acquire(key, options("alpha"), ["--cwd", "alpha"])!;
    assert.equal(spawned.length, 2);
    again.dispose();
    beta.dispose();
    await beta.waitForExit();
    assert.equal(spawned[0]!.disposed, 1);
    assert.equal(spawned[0]!.requests.length, 4);
    const fresh = pool.acquire(key, options("beta"), ["--cwd", "beta"])!;
    const sibling = pool.acquire(key, options("alpha"), ["--cwd", "alpha"])!;
    assert.equal(spawned.length, 3);

    // 3. A failure retires the process for every lease.
    spawned[2]!.failing = true;
    await assert.rejects(fresh.request({}), /transport lost/);
    assert.equal(spawned[2]!.disposed, 1);
    await sibling.close();
    assert.deepEqual(spawned[2]!.requests, [{ project: ["--cwd", "beta"] }]);
    assert.equal(spawned[2]!.closed, 1);
    fresh.dispose();
    pool.acquire(key, options("beta"), ["--cwd", "beta"])!;
    assert.equal(spawned.length, 4);
    await pool.close();
    assert.equal(spawned[1]!.closed, 1);
    assert.equal(spawned[3]!.closed, 1);
    await gamma.waitForExit();
  };

function options(cwd: string): ResidentCheckProcessOptions {
  return { args: ["check-serve"], binary: "lint", cwd, env: {} };
}

class FakeProcess implements ResidentCheckProcessPool.Process {
  public readonly requests: ResidentCheckRequest[] = [];
  public closed = 0;
  public disposed = 0;
  public failing = false;
  private readonly exited: Promise<void>;
  private exit!: () => void;

  public constructor(public readonly options: ResidentCheckProcessOptions) {
    this.exited = new Promise((resolve) => (this.exit = resolve));
  }

  public request(payload: ResidentCheckRequest): Promise<ResidentCheckResult> {
    this.requests.push(payload);
    if (this.failing) return Promise.reject(new Error("transport lost"));
    return Promise.resolve({
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
      telemetry: {
        pid: 1,
        programLoads: 1,
        programUpdates: 0,
        reused: false,
      },
    });
  }

  public dispose(): void {
    ++this.disposed;
    this.exit();
  }

  public waitForExit(): Promise<void> {
    return this.exited;
  }

  public async close(): Promise<void> {
    ++this.closed;
    this.dispose();
    await this.exited;
  }
}
