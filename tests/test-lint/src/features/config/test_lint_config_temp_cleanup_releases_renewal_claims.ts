import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { removeEvaluationTempDir } from "../../../../../packages/lint/src/internal/configToolchain";
import { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/internal/createConfigLoaderTempDirectory";
import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies lint config evaluator temp cleanup drops `OwnedTempDirectory`
 * renewal claims instead of leaking entries in `RenewedClaim`.
 *
 * `createConfigLoaderTempDirectory` allocates scratch folders through
 * `OwnedTempDirectory.create`, which registers each directory with
 * `RenewedClaim`. Removing the directory with raw `fs.rmSync` leaves the claim
 * and its renewal timer alive after cleanup.
 *
 * 1. Allocate a config-loader temp directory via `createConfigLoaderTempDirectory`
 *    with the native volume adapter.
 * 2. Clean it up via `removeEvaluationTempDir`.
 * 3. Run `RenewedClaim.renew` at a future timestamp and require zero renewal
 *    writes for the removed directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production createConfigLoaderTempDirectory and removeEvaluationTempDir against RenewedClaim.renew on a real temporary directory.
 * @evidence contracts/testing.md#independent-expectations After cleanup the directory must be gone and a future renewal round must observe zero claims for it.
 * @evidence contracts/testing.md#distinguishing-cases Verifies both directory removal and zero renewal callbacks on the exact allocated path.
 * @evidence contracts/testing.md#execution-ownership Pure in-process TS unit over a disposable temporary directory with cleanup in finally and zero subprocesses.
 */
export function test_lint_config_temp_cleanup_releases_renewal_claims(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lint-temp-claim-"),
  );
  const projectDir = path.join(root, "project");
  const systemTemp = path.join(root, "temp");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(systemTemp, { recursive: true });
  const configPath = path.join(projectDir, "lint.config.ts");
  fs.writeFileSync(configPath, "export default {};\n", "utf8");

  const day = 24 * 60 * 60 * 1000;
  const future = Date.now() + 2 * day;
  let allocated = "";
  try {
    allocated = createConfigLoaderTempDirectory(
      configPath,
      systemTemp,
      undefined,
      projectDir,
      {},
    );
    assert.equal(fs.existsSync(allocated), true);

    removeEvaluationTempDir(allocated);
    assert.equal(fs.existsSync(allocated), false);

    const renewed: string[] = [];
    RenewedClaim.renew(future, (file) => {
      if (file === allocated) renewed.push(file);
    });
    assert.deepEqual(renewed, []);
  } finally {
    if (allocated) RenewedClaim.remove(allocated);
    fs.rmSync(root, { force: true, recursive: true });
  }
}
