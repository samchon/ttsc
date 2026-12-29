import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { disposeFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/disposeFilesystemClockReference";
import { removeCaptureScratch } from "../../../../../packages/unplugin/src/core/transform/generation/removeCaptureScratch";
import { createTransformScratchDirectory } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformScratchDirectory";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every `@ttsc/unplugin` cleanup boundary drops its
 * `OwnedTempDirectory` renewal claim so released scratch, clock-reference, and
 * spill directories do not accumulate in `RenewedClaim`.
 *
 * 1. Create a scratch directory and remove it via `removeCaptureScratch`; require
 *    zero remaining renewal claims.
 * 2. Create a clock-reference directory and dispose it via
 *    `disposeFilesystemClockReference` (both empty and with a foreign child);
 *    require zero remaining claims and foreign child preservation.
 * 3. Create and release a spilled output generation via `TransformOutputSpill`;
 *    require zero remaining claims under its installation temp directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `createTransformScratchDirectory`, `removeCaptureScratch`, `disposeFilesystemClockReference`, and `TransformOutputSpill.retain`/`release` against `RenewedClaim.renew`.
 * @evidence contracts/testing.md#independent-expectations Released temp directories must never be renewed on a future pass, and a foreign child inside a clock directory must survive non-recursive disposal.
 * @evidence contracts/testing.md#distinguishing-cases Covers recursive capture scratch removal, empty and non-empty clock disposal, and spilled generation release.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over private temporary directories owned by `TestProject`; starts no compiler or process.
 */
export async function test_owned_temp_cleanup_drops_renewal_claims(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-claims-"),
  );
  const project = path.join(root, "project");
  const installationTemp = path.join(
    project,
    "node_modules",
    ".cache",
    "ttsc",
    "temp",
  );
  const externalTemp = path.join(root, "temp");
  fs.mkdirSync(installationTemp, { recursive: true });
  fs.mkdirSync(externalTemp, { recursive: true });
  const tsconfig = path.join(project, "tsconfig.json");
  fs.writeFileSync(tsconfig, "{}");

  const day = 24 * 60 * 60 * 1000;
  const future = Date.now() + 2 * day;
  const ledger = new TestFailureLedger();

  const renewalsUnder = (prefix: string): string[] => {
    const renewed: string[] = [];
    RenewedClaim.renew(future, (file) => {
      if (file.startsWith(prefix)) renewed.push(file);
    });
    return renewed;
  };

  await ledger.rowAsync("removeCaptureScratch drops claim", async () => {
    const scratch = createTransformScratchDirectory(project, undefined, [
      externalTemp,
    ]);
    await removeCaptureScratch(scratch);
    assert.equal(fs.existsSync(scratch), false);
    assert.deepEqual(renewalsUnder(scratch), []);
  });

  ledger.row("disposeFilesystemClockReference drops claim on empty dir", () => {
    const clockDir = createTransformScratchDirectory(project, undefined, [
      externalTemp,
    ]);
    disposeFilesystemClockReference(clockDir);
    assert.equal(fs.existsSync(clockDir), false);
    assert.deepEqual(renewalsUnder(clockDir), []);
  });

  ledger.row(
    "disposeFilesystemClockReference drops claim and keeps foreign file",
    () => {
      const clockDir = createTransformScratchDirectory(project, undefined, [
        externalTemp,
      ]);
      const foreign = path.join(clockDir, "keep.txt");
      fs.writeFileSync(foreign, "keep");
      disposeFilesystemClockReference(clockDir);
      assert.equal(fs.readFileSync(foreign, "utf8"), "keep");
      assert.deepEqual(renewalsUnder(clockDir), []);
    },
  );

  await ledger.rowAsync(
    "TransformOutputSpill.release drops claim",
    async () => {
      const result = {
        type: "success" as const,
        typescript: { "big.ts": "a".repeat(8 * 1024 * 1024) },
      };
      const cached: TtscCachedProjectTransform = {
        authority: GenerationAuthority.REUSABLE,
        inputHashes: {},
        membershipPolicy: readProjectMembershipPolicy(tsconfig),
        projectRoot: project,
        result,
        tsconfig,
      };
      await TransformOutputSpill.retain(cached, () => true);
      TransformOutputSpill.release(result);
      assert.deepEqual(renewalsUnder(installationTemp), []);
    },
  );

  ledger.throwIfFailed("unplugin temp cleanup leaked RenewedClaim entries");
}
