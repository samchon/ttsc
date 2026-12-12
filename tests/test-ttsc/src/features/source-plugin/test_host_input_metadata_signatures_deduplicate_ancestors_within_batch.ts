import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { HostInputMetadataSignatures } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputMetadataSignatures";

/**
 * Verifies `HostInputMetadataSignatures` shares ancestor metadata lookups
 * across sibling missing inputs within one batch, fails closed on broken
 * symlinks, and observes filesystem mutations afresh in a subsequent batch.
 *
 * 1. Observe multiple missing sibling paths under a shared missing directory plus
 *    an existing file and duplicate input through counting `lstatSync` /
 *    `statSync` callbacks; assert each distinct visited path is statted once
 *    and missing paths bind to the nearest existing ancestor.
 * 2. Create one of the missing branches and run a fresh `observeAll` batch; assert
 *    the created path's signature changes from the missing-ancestor form.
 * 3. Point a symlink at a missing target and verify `observeAll` returns
 *    `undefined` rather than fabricating a cache proof.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls HostInputMetadataSignatures.observeAll and createBatch over real temporary directories, files and symlinks with counting stat callbacks, checking exact syscall deduplication, nearest-ancestor binding and broken-link refusal.
 * @evidence contracts/testing.md#independent-expectations Exact visited-path sets, relative missing-tail prefixes and real filesystem creation/link states define expected outputs independently of implementation internals.
 * @evidence contracts/testing.md#distinguishing-cases Shared missing ancestors and duplicate inputs inside one batch contrast with fresh post-mutation batches and broken symbolic links returning undefined.
 * @evidence contracts/testing.md#execution-ownership Discovered unit calls the maintained helper directly over an owned temporary directory removed in finally; no compiler, Go process or host runs.
 */
export function test_host_input_metadata_signatures_deduplicate_ancestors_within_batch(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-meta-sig-")),
  );
  try {
    const present = path.join(root, "tsconfig.json");
    fs.writeFileSync(present, "{}\n");
    const missingDir = path.join(root, "node_modules");
    const missingA = path.join(missingDir, "pkg-a", "package.json");
    const missingB = path.join(missingDir, "pkg-b", "package.json");
    const missingC = path.join(missingDir, "pkg-c", "package.json");

    const lstatCounts = new Map<string, number>();
    const countingOps: HostInputMetadataSignatures.FilesystemOperations = {
      lstatSync: ((target: fs.PathLike, options?: fs.StatSyncOptions) => {
        const key = path.resolve(String(target));
        lstatCounts.set(key, (lstatCounts.get(key) ?? 0) + 1);
        return fs.lstatSync(
          target,
          options as fs.StatSyncOptions & { bigint: true },
        );
      }) as typeof fs.lstatSync,
      statSync: fs.statSync,
    };

    const first = HostInputMetadataSignatures.observeAll(
      [present, missingA, missingB, missingC, present],
      countingOps,
    );
    assert.ok(first !== undefined, "expected valid signatures for batch");
    assert.equal(
      lstatCounts.get(root),
      1,
      "shared existing ancestor should be lstat'd once across all missing siblings",
    );
    assert.equal(
      lstatCounts.get(missingDir),
      1,
      "shared missing node_modules directory should be lstat'd once across all siblings",
    );
    assert.equal(
      lstatCounts.get(present),
      1,
      "duplicate present input should be lstat'd once within one batch",
    );
    assert.ok(
      first[missingA]!.startsWith(`${path.relative(root, missingA)}:`),
      "missing path signature must anchor at nearest existing ancestor",
    );
    assert.ok(
      first[present]!.startsWith(":"),
      "existing file signature must carry empty relative tail",
    );

    // Creating one missing branch must be observed afresh by a new batch.
    fs.mkdirSync(path.dirname(missingA), { recursive: true });
    fs.writeFileSync(missingA, '{"name":"pkg-a"}\n');
    const second = HostInputMetadataSignatures.observeAll([
      present,
      missingA,
      missingB,
    ]);
    assert.ok(second !== undefined);
    assert.notEqual(
      second[missingA],
      first[missingA],
      "fresh batch must detect creation of a previously missing path",
    );
    assert.ok(
      second[missingA]!.startsWith(":"),
      "created file must now anchor at itself",
    );
    assert.ok(
      second[missingB]!.startsWith(`${path.relative(missingDir, missingB)}:`),
      "still-missing sibling must now anchor at the newly created node_modules ancestor",
    );

    // Broken symlinks must fail closed as undefined.
    const broken = path.join(root, "broken-link");
    try {
      fs.symlinkSync(path.join(root, "does-not-exist"), broken, "file");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") return;
      throw error;
    }
    assert.equal(
      HostInputMetadataSignatures.observeAll([present, broken]),
      undefined,
      "broken symlink must fail closed as undefined",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
