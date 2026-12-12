import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies that a host replacement separates leases while preserving current
 * leases and reuse for the same executable.
 *
 * 1. Acquire two projects around a change to the first script's access time.
 * 2. Rewrite the script at the same size and mtime, then replace it with a
 *    different file holding the same bytes. Acquire a project after each edit.
 * 3. Compare transform process keys for the same sequence of file changes.
 * 4. Release each identity and verify the leases remain independent.
 *
 * @evidence contracts/testing.md#behavioral-verification The check pool and transform dispatcher observe the same actual file. An injected check spawner records allocations and retirement.
 * @evidence contracts/testing.md#independent-expectations Authored bytes, explicit mtimes and a same-volume rename establish which executable each project selects. The injected spawner records each launch independently of the pool's key.
 * @evidence contracts/testing.md#distinguishing-cases An access-time change allows sharing, while a same-size rewrite with restored mtime and a same-content replacement each start separately. Previous leases stay usable.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary file and a pool with no native child.
 */
export async function test_resident_check_process_pool_observes_executable_replacement(): Promise<void> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-check-identity-"));
  const binary = path.join(cwd, "host.cjs");
  const replacement = path.join(cwd, "next.cjs");
  const stamp = new Date("2020-01-01T00:00:00Z");
  const accessed = new Date("2021-01-01T00:00:00Z");
  const started: string[] = [];
  const closed: string[] = [];
  const pool = new ResidentCheckProcessPool(() => {
    const version = fs.readFileSync(binary, "utf8");
    started.push(version);
    return {
      close: async () => {},
      dispose: () => void closed.push(version),
      waitForExit: async () => {},
      request: async () => ({
        status: 0,
        stdout: version,
        stderr: "",
        diagnostics: [],
        telemetry: {
          pid: 0,
          programLoads: 0,
          programUpdates: 0,
          reused: false,
        },
      }),
    };
  });
  const env = {};
  const keys: string[] = [];
  const lease = (project: string) => {
    const prepared = ResidentTransformServeHosts.prepare({
      binary,
      cwd,
      env,
      args: [project],
    });
    assert.ok(prepared);
    keys.push(prepared.key);
    return pool.acquire(
      ResidentCheckProcessPool.key(binary, "probe", env),
      {
        args: ["check-serve", project],
        binary,
        cwd,
        env,
      },
      [project],
    )!;
  };
  try {
    fs.writeFileSync(binary, "old");
    fs.utimesSync(binary, stamp, stamp);
    const alpha = lease("alpha");
    await fs.promises.utimes(binary, accessed, stamp);
    const beta = lease("beta");
    assert.deepEqual(started, ["old"]);

    fs.writeFileSync(binary, "new");
    fs.utimesSync(binary, accessed, stamp);
    const gamma = lease("gamma");
    assert.deepEqual(started, ["old", "new"]);

    fs.writeFileSync(replacement, "new");
    fs.utimesSync(replacement, accessed, stamp);
    fs.renameSync(replacement, binary);
    const delta = lease("delta");
    assert.deepEqual(started, ["old", "new", "new"]);
    assert.ok(keys[0] === keys[1], "access time must not split a host");
    assert.ok(keys[1] !== keys[2], "rewritten bytes need a new host");
    assert.ok(keys[2] !== keys[3], "a replacement file needs a new host");
    assert.equal((await alpha.request({})).stdout, "old");
    assert.equal((await gamma.request({})).stdout, "new");
    await alpha.close();
    await beta.close();
    assert.deepEqual(closed, ["old"]);
    await gamma.close();
    assert.deepEqual(closed, ["old", "new"]);
    assert.equal((await delta.request({})).stdout, "new");
    await delta.close();
    assert.deepEqual(closed, ["old", "new", "new"]);
  } finally {
    await pool.close();
    fs.rmSync(cwd, { recursive: true });
  }
}
