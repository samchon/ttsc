import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";

/**
 * Verifies that a host replacement separates leases while preserving current
 * leases and reuse for the same executable.
 *
 * 1. Acquire two projects from the first script at the same path.
 * 2. Replace the script and acquire a third project from the new script.
 * 3. Release each identity and verify the other identity remains independent.
 *
 * @evidence contracts/testing.md#behavioral-verification The pool observes an actual file while an injected spawner records allocations and retirement.
 * @evidence contracts/testing.md#independent-expectations The differing bytes and sizes establish the replacement, and spawning is observed independently of the pool's key.
 * @evidence contracts/testing.md#distinguishing-cases The original file shares, the replaced file starts separately, and a lease on the original remains usable.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary file and a pool with no native child.
 */
export async function test_resident_check_process_pool_observes_executable_replacement(): Promise<void> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-check-identity-"));
  const binary = path.join(cwd, "host.cjs");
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
  const lease = (project: string) =>
    pool.acquire(
      ResidentCheckProcessPool.key(binary, "probe", env),
      {
        args: ["check-serve", project],
        binary,
        cwd,
        env,
      },
      [project],
    )!;
  try {
    fs.writeFileSync(binary, "old");
    const alpha = lease("alpha");
    const beta = lease("beta");
    assert.deepEqual(started, ["old"]);
    fs.writeFileSync(binary, "replacement");
    const gamma = lease("gamma");
    assert.deepEqual(started, ["old", "replacement"]);
    assert.equal((await alpha.request({})).stdout, "old");
    assert.equal((await gamma.request({})).stdout, "replacement");
    await alpha.close();
    await beta.close();
    assert.deepEqual(closed, ["old"]);
    await gamma.close();
    assert.deepEqual(closed, ["old", "replacement"]);
  } finally {
    await pool.close();
    fs.unlinkSync(binary);
    fs.rmdirSync(cwd);
  }
}
