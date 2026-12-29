import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { captureProcessOutput } from "../../../../packages/graph/src/nativeExecutable";
import { RenewedClaim } from "../../../../packages/ttsc/src/internal/RenewedClaim";
import { TestProject } from "../../../utils/src/TestProject";
import { suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies graph temporary-directory owners release their RenewedClaim entries
 * when their directories are disposed, swept or cleaned up at exit.
 *
 * `OwnedTempDirectory.create` registers every created directory with
 * `RenewedClaim` so another process table does not collect it while its owner
 * lives. Removing a directory with raw `fs.rmSync` without calling
 * `OwnedTempDirectory.release` or `OwnedTempDirectory.forget` leaks its claim
 * entry and keeps the shared renewal interval alive for the rest of the
 * process.
 *
 * 1. Create and dispose a `captureProcessOutput` capture, then run
 *    `RenewedClaim.renew` far in the future and require zero renewed paths
 *    beneath the test temporary root.
 * 2. Publish an artifact set so `ArtifactPublication` creates an exchange
 *    directory, remove that directory to simulate a temp sweep, publish again,
 *    and run the host's `atExit` cleanup; require zero renewed paths beneath
 *    the test temporary root.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the real `captureProcessOutput` and `ArtifactPublication.publish` entry points over a temporary directory and observes `RenewedClaim.renew` directly to prove no claim survives disposal, sweep or exit cleanup.
 * @evidence contracts/testing.md#independent-expectations The expected list of active renewal claims beneath the test temporary directory after disposal and exit cleanup is empty (`[]`), derived from the `OwnedTempDirectory` ownership contract rather than the callers' implementation.
 * @evidence contracts/testing.md#distinguishing-cases Covers both `OwnedTempDirectory.create` callers in `@ttsc/graph`: process output capture disposal (`nativeExecutable.ts`), swept-directory replacement and `atExit` cleanup (`ArtifactPublication.ts`).
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over a temporary folder removed in `finally`, with supplied publisher answers and an injected `RenewedClaim.renew` writer so no process spawns and no wall-clock timer waits.
 */
export function test_ttscgraph_owned_temp_claims_release_on_disposal(): void {
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-temp-claims-"),
  );
  const cwd = path.join(temporary, "project");
  fs.mkdirSync(cwd);
  const prefix = `${temporary}${path.sep}`;
  const activeClaims = (): string[] => {
    const renewed: string[] = [];
    RenewedClaim.renew(Date.UTC(2099, 0, 1), (file) => {
      if (file.startsWith(prefix)) renewed.push(file);
    });
    return renewed;
  };
  try {
    // 1. Disposing a process output capture drops its RenewedClaim entry.
    const capture = captureProcessOutput(cwd, () => temporary);
    capture.dispose();
    assert.deepEqual(
      activeClaims(),
      [],
      "captureProcessOutput.dispose() must release its OwnedTempDirectory claim",
    );

    // 2. Swept and atExit-cleaned exchange directories drop their claims.
    const publisher = { binary: "/plugin/lint", manifest: "[]" };
    const artifact =
      '[{"address":"a.md","kind":"markdown_document","readable":"a","file":"a.md"}]';
    const supplied = suppliedGraphHost({
      temporary,
      plugins: () => [publisher],
      run: () => ({ stdout: artifact }),
    });
    const first = ArtifactPublication.publish(
      { cwd, tsconfig: "tsconfig.json" },
      supplied.host,
    );
    assert.ok(first.file !== null);
    const firstDir = path.dirname(first.file);
    fs.rmSync(firstDir, { force: true, recursive: true });

    const second = ArtifactPublication.publish(
      { cwd, tsconfig: "tsconfig.json" },
      supplied.host,
    );
    assert.ok(second.file !== null);
    for (const leave of supplied.leaving) leave();
    assert.deepEqual(
      activeClaims(),
      [],
      "swept and atExit-cleaned exchange directories must release their OwnedTempDirectory claims",
    );
  } finally {
    for (const leaked of activeClaims()) RenewedClaim.remove(leaked);
    fs.rmSync(temporary, { force: true, recursive: true });
  }
}
