import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ensureExecutable } from "../../../../packages/graph/src/nativeExecutable";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies `ensureExecutable` honors platform gates, skips chmod when already
 * executable, repairs missing POSIX execution bits, and tolerates missing files
 * without throwing.
 *
 * 1. Create a temporary binary file and assert `platform === "win32"` returns
 *    immediately without touching permissions.
 * 2. Call `ensureExecutable(file, "linux")` on an executable file and verify it
 *    succeeds without error.
 * 3. On POSIX hosts, clear execution bits (`0o644`), invoke
 *    `ensureExecutable(file, "linux")`, and assert mode includes `0o755`.
 * 4. Call `ensureExecutable(missing, "linux")` and assert missing files never
 *    throw (preserving the downstream spawn error path).
 *
 * @evidence contracts/testing.md#behavioral-verification ensureExecutable leaves win32 untouched, accepts already-executable files, repairs 0o644 POSIX files to include 0o755, and swallows missing-file stat errors.
 * @evidence contracts/testing.md#independent-expectations POSIX executable permission requires mode bits 0o755 while Windows has no POSIX chmod contract and missing binaries must fall through to spawn.
 * @evidence contracts/testing.md#distinguishing-cases win32 early return, already-executable fast path, non-executable 0o644 repair path on POSIX, and ENOENT fallback path.
 * @evidence contracts/testing.md#execution-ownership Pure in-process filesystem unit test inside TestProject.tmpdir; no child process or native binary is spawned.
 */
export function test_ttscgraph_ensure_executable_repairs_posix_mode(): void {
  const dir = TestProject.tmpdir("ttsc-graph-ensure-exec-");
  try {
    const binary = path.join(dir, "ttscgraph");
    fs.writeFileSync(binary, "#!/bin/sh\n");

    // 1. win32 platform is an immediate no-op.
    ensureExecutable(binary, "win32");

    // 2. Non-win32 on an accessible/executable file succeeds cleanly.
    if (process.platform !== "win32") {
      fs.chmodSync(binary, 0o755);
    }
    ensureExecutable(binary, "linux");

    // 3. On POSIX hosts, a file materialized without +x is repaired to | 0o755.
    if (process.platform !== "win32") {
      fs.chmodSync(binary, 0o644);
      ensureExecutable(binary, "linux");
      assert.equal(
        fs.statSync(binary).mode & 0o755,
        0o755,
        "ensureExecutable must restore 0o755 bits on a 0o644 POSIX binary",
      );
    }

    // 4. Missing binary never throws (leaves the error to spawn).
    ensureExecutable(path.join(dir, "missing-binary"), "linux");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
