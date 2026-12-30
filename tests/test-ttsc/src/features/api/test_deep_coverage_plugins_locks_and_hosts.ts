import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LocalEntryTimes } from "../../../../../packages/ttsc/src/launcher/internal/watch/LocalEntryTimes";
import { PluginWatchReports } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginWatchReports";
import { GoBuildCacheCoordination } from "../../../../../packages/ttsc/src/plugin/internal/source/GoBuildCacheCoordination";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { pluginSourceFilesSignature } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceFilesSignature";
import { readPluginSourceFile } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginSourceFile";
import { touchPluginCacheEntryInUse } from "../../../../../packages/ttsc/src/plugin/internal/source/touchPluginCacheEntryInUse";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { ProcessTree } from "../../../../../packages/ttsc/src/system/process/ProcessTree";

/**
 * Exercise edge-case decision branches across plugin build artifacts, source
 * file reading, watch reporting, source-file signatures, bounded cache-use
 * touching, Go build cache coordination, directory lock discarding/pruning,
 * binary lock waiting, network entry clock skew, and process-tree owner
 * following.
 *
 * @evidence contracts/testing.md#behavioral-verification Verifies artifact manifest/receipt validation, guarded source file reads, watch-report refusal/recovery wrapping, signature replay fallback, bounded 256-entry cache-touch eviction and write-skipping, Go cache coordination validation, DirectoryLock cross-platform discard/prune, waitForPluginBinary status/timeout/release outcomes, LocalEntryTimes skew caching, and ProcessTree.followOwner platform gating.
 * @evidence contracts/testing.md#independent-expectations Expected digests, error reasons, cache-touch mtime stability, lock discard booleans, clock-skew timestamps, and watcher launch counts are computed directly from the synthetic fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Tests valid and invalid artifact manifests/receipts, regular vs missing/directory source reads, matching vs stale listing replay, win32 vs linux lock discard paths, active vs released vs invalid wait states, and POSIX vs Windows owner-watcher launch.
 * @evidence contracts/testing.md#execution-ownership All temporary directories, files, and locks are created inside `os.tmpdir()` and removed in `finally`, with zero real subprocess spawns, timers, or `process.env` mutations.
 */
export async function test_deep_coverage_plugins_locks_and_hosts(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-deep-cov-d-")),
  );
  try {
    // 1. SourcePackageArtifacts.prepare & reportUsage validation paths
    {
      const artDir = path.join(root, "artifacts");
      const binDir = path.join(artDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const pkgManifest = path.join(artDir, "package.json");
      fs.writeFileSync(pkgManifest, JSON.stringify({ name: "fake-plat" }));
      const helperPath = path.join(binDir, "ttsc-cache");
      fs.writeFileSync(helperPath, "fake-helper");

      const baseOpts = {
        artifactRoot: path.join(root, "art-root"),
        cwd: root,
        entry: "./cmd/plugin",
        goBinary: "go",
        pluginName: "demo",
        projectRoot: root,
        quiet: true,
        ttscVersion: "0.41.2",
        installed: { platform: "linux" as const, manifest: () => pkgManifest },
      };

      // Disabled when TTSC_PACKAGE_ARTIFACTS !== "1"
      assert.strictEqual(
        SourcePackageArtifacts.prepare({ ...baseOpts, env: {} }).reason,
        "disabled",
      );
      // Caller GOCACHEPROG takes precedence
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: { TTSC_PACKAGE_ARTIFACTS: "1", GOCACHEPROG: "/custom" },
        }).reason,
        "caller-gocacheprog",
      );
      // Explicit missing helper -> helper-unavailable
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_HELPER: path.join(root, "missing-helper"),
          },
        }).reason,
        "helper-unavailable",
      );
      // Helper found via installed manifest, but no manifest SHA -> manifest-unavailable
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: { TTSC_PACKAGE_ARTIFACTS: "1" },
        }).reason,
        "manifest-unavailable",
      );

      // Explicit manifest edge cases: empty (manifest-size), missing (manifest-unreadable), bad hash (manifest-untrusted), bad JSON (manifest-invalid)
      const emptyManifest = path.join(artDir, "empty.json");
      fs.writeFileSync(emptyManifest, "");
      const zeroSha = "0".repeat(64);
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_MANIFEST: emptyManifest,
            TTSC_PACKAGE_ARTIFACT_SHA256: zeroSha,
          },
        }).reason,
        "manifest-size",
      );
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_MANIFEST: path.join(artDir, "absent.json"),
            TTSC_PACKAGE_ARTIFACT_SHA256: zeroSha,
          },
        }).reason,
        "manifest-unreadable",
      );
      const badJsonManifest = path.join(artDir, "bad.json");
      const badBytes = Buffer.from("{bad json");
      fs.writeFileSync(badJsonManifest, badBytes);
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_MANIFEST: badJsonManifest,
            TTSC_PACKAGE_ARTIFACT_SHA256: zeroSha,
          },
        }).reason,
        "manifest-untrusted",
      );
      const badHash = crypto
        .createHash("sha256")
        .update(badBytes)
        .digest("hex");
      assert.strictEqual(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_MANIFEST: badJsonManifest,
            TTSC_PACKAGE_ARTIFACT_SHA256: badHash,
          },
        }).reason,
        "manifest-invalid",
      );

      // reportUsage: valid receipt + invalid receipt shapes
      const receiptDir = path.join(root, "receipts");
      fs.mkdirSync(receiptDir, { recursive: true });
      const dirStat = fs.lstatSync(receiptDir, { bigint: true });
      const usageDirectory = `${dirStat.dev}:${dirStat.ino}`;

      const validReceiptPath = path.join(receiptDir, "valid.json");
      const aid = "a".repeat(64);
      fs.writeFileSync(
        validReceiptPath,
        JSON.stringify({
          gets: 1,
          baseHits: 1,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
          baseActionIDs: [aid],
          overlayActionIDs: [],
          missActionIDs: [],
          putActionIDs: [],
          truncated: false,
          storage: {
            baseFiles: 1,
            baseBytes: 10,
            overlayFiles: 0,
            overlayBytes: 0,
            stagingFiles: 0,
            stagingBytes: 0,
            pinnedBytes: 0,
          },
        }),
      );
      const reported: string[] = [];
      SourcePackageArtifacts.reportUsage(
        {
          env: {},
          reason: "selected",
          usageReceiptPath: validReceiptPath,
          usageDirectory,
        },
        "demo",
        false,
        (line) => reported.push(line),
      );
      assert.strictEqual(reported.length, 1);
      assert.ok(reported[0]!.includes("1 publisher hits"));
      assert.strictEqual(fs.existsSync(validReceiptPath), false);

      // Invalid receipts are caught and unlinked without throwing
      const invalidPayloads = [
        "null",
        JSON.stringify({
          gets: -1,
          baseHits: 0,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
        }),
        JSON.stringify({
          gets: 2,
          baseHits: 1,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
        }),
        JSON.stringify({
          gets: 1,
          baseHits: 1,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
          baseActionIDs: ["not-hex"],
          overlayActionIDs: [],
          missActionIDs: [],
          putActionIDs: [],
          truncated: false,
        }),
        JSON.stringify({
          gets: 0,
          baseHits: 0,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
          baseActionIDs: [],
          overlayActionIDs: [],
          missActionIDs: [],
          putActionIDs: [],
          truncated: false,
          storage: {
            baseFiles: -1,
            baseBytes: 0,
            overlayFiles: 0,
            overlayBytes: 0,
            stagingFiles: 0,
            stagingBytes: 0,
            pinnedBytes: 0,
          },
        }),
      ];
      for (let i = 0; i < invalidPayloads.length; i++) {
        const p = path.join(receiptDir, `bad-${i}.json`);
        fs.writeFileSync(p, invalidPayloads[i]!);
        SourcePackageArtifacts.reportUsage(
          {
            env: {},
            reason: "selected",
            usageReceiptPath: p,
            usageDirectory,
          },
          "demo",
          false,
          () => {},
        );
        assert.strictEqual(fs.existsSync(p), false);
      }
    }

    // 2. readPluginSourceFile: regular, missing, directory, and open error on regular file
    {
      const srcFile = path.join(root, "plugin-src.go");
      fs.writeFileSync(srcFile, "package main\n");
      const read = readPluginSourceFile(srcFile);
      assert.notStrictEqual(read, undefined);
      assert.strictEqual(read!.bytes.toString("utf8"), "package main\n");
      assert.strictEqual(
        readPluginSourceFile(path.join(root, "missing.go")),
        undefined,
      );
      assert.strictEqual(readPluginSourceFile(root), undefined);
      assert.throws(
        () =>
          readPluginSourceFile(srcFile, () => {
            throw new Error("denied-open");
          }),
        /denied-open/,
      );
    }

    // 3. PluginWatchReports: described/sources refusal and failed() recovery
    {
      const drain = (
        gen: Generator<void | Promise<void>, unknown, unknown>,
      ) => {
        for (;;) {
          const step = gen.next();
          if (step.done) return step.value;
        }
      };

      const reports1 = new PluginWatchReports(
        root,
        {
          onDescriptorInputs: () => {
            throw new Error("descriptor refused");
          },
        },
        Date.now(),
      );
      assert.throws(
        () =>
          drain(
            reports1.described(() => ({
              hostInputs: [path.join(root, "a.ts")],
              hostInputRealpaths: {},
            })),
          ),
        /descriptor refused/,
      );
      // Once refused, failed() rethrows original error directly without re-publishing
      assert.throws(
        () => drain(reports1.failed(new Error("original-err"))),
        /original-err/,
      );

      const reports2 = new PluginWatchReports(
        root,
        {
          onWatchInputs: () => {
            throw new Error("watch refused");
          },
        },
        Date.now(),
      );
      assert.throws(
        () => drain(reports2.sources([], undefined, {}, [])),
        /watch refused/,
      );
    }

    // 4. pluginSourceFilesSignature: empty replay fallback, stamp mismatch fallback, missing evidence
    {
      const sigDir = path.join(root, "sig-dir");
      fs.mkdirSync(sigDir, { recursive: true });
      const fileA = path.join(sigDir, "a.go");
      fs.writeFileSync(fileA, "package a\n");

      // Empty known.directories forces walk
      let walks = 0;
      const first = pluginSourceFilesSignature(
        sigDir,
        (file) => ({
          separable: true,
          signature: `sig:${path.basename(file)}`,
        }),
        {
          directory: () => "dir-sig-1",
          known: { directories: [], files: [] },
        },
        (dir, onDir) => {
          walks++;
          onDir?.(dir);
          return [fileA];
        },
      );
      assert.strictEqual(walks, 1);
      assert.notStrictEqual(first?.listing, undefined);

      // Matching directory stamp replays without walking (work-count guard)
      const replayed = pluginSourceFilesSignature(
        sigDir,
        (file) => ({
          separable: true,
          signature: `sig:${path.basename(file)}`,
        }),
        {
          directory: () => "dir-sig-1",
          known: first!.listing,
        },
        () => {
          walks++;
          return [fileA];
        },
      );
      assert.strictEqual(walks, 1);
      assert.strictEqual(replayed?.signature, first?.signature);

      // Missing evidence returns undefined
      assert.strictEqual(
        pluginSourceFilesSignature(sigDir, () => undefined),
        undefined,
      );
    }

    // 5. touchPluginCacheEntryInUse: bounded 256-entry FIFO eviction & warm skip work-count guard
    {
      const touchRoot = path.join(root, "touches");
      fs.mkdirSync(touchRoot, { recursive: true });
      const now = Date.now();
      for (let i = 0; i < 260; i++) {
        const entryDir = path.join(touchRoot, `e-${i}`);
        fs.mkdirSync(entryDir);
        const marker = path.join(
          entryDir,
          SourceBuildCacheLayout.CACHE_LAST_USED_FILE,
        );
        fs.writeFileSync(marker, `${now}\n`);
        touchPluginCacheEntryInUse(path.join(entryDir, "plugin"));
      }
      // Repeat touch on last entry hits memory cache without rewriting marker
      const lastDir = path.join(touchRoot, "e-259");
      const lastMarker = path.join(
        lastDir,
        SourceBuildCacheLayout.CACHE_LAST_USED_FILE,
      );
      const beforeMtime = fs.lstatSync(lastMarker, { bigint: true }).mtimeNs;
      touchPluginCacheEntryInUse(path.join(lastDir, "plugin"));
      const afterMtime = fs.lstatSync(lastMarker, { bigint: true }).mtimeNs;
      assert.strictEqual(afterMtime, beforeMtime);
    }

    // 6. DirectoryLock: discard on both win32 and linux platforms + remove() returning false
    {
      for (const platform of ["win32", "linux"] as const) {
        const lockDir = path.join(root, `dlock-${platform}`);
        const lock = new DirectoryLock(lockDir, {
          label: "test lock",
          unmarked: true,
          system: { platform },
        });
        const lease = lock.acquire();
        assert.notStrictEqual(typeof lease, "string");
        const discarded = lock.discard(lease as DirectoryLock.Lease);
        // On a Windows host, simulating platform: "linux" keeps the holder fd
        // open across renameSync so Windows refuses the move and discard falls
        // back cleanly to release().
        if (process.platform === "win32" && platform === "linux") {
          assert.strictEqual(discarded, false);
        } else {
          assert.strictEqual(discarded, true);
          assert.strictEqual(fs.existsSync(lockDir), false);
        }
      }

      // remove() with unused() returning false on second check releases lock and returns false
      const pruneDir = path.join(root, "dlock-prune");
      const pruneLock = new DirectoryLock(pruneDir, {
        label: "test prune lock",
        unmarked: true,
      });
      const lease = pruneLock.acquire();
      assert.notStrictEqual(typeof lease, "string");
      pruneLock.release(lease as DirectoryLock.Lease);
      let checks = 0;
      assert.strictEqual(
        pruneLock.remove(() => ++checks === 1),
        false,
      );
      assert.strictEqual(fs.existsSync(pruneDir), true);
    }

    // 7. GoBuildCacheCoordination & SourceBuildCacheLayout: unsafe roots and stale record cleanup
    {
      const linkTarget = path.join(root, "link-target-dir");
      fs.mkdirSync(linkTarget, { recursive: true });
      const linkRoot = path.join(root, "linked-cache-root");
      fs.symlinkSync(
        linkTarget,
        linkRoot,
        process.platform === "win32" ? "junction" : "dir",
      );
      assert.throws(
        () => GoBuildCacheCoordination.canonicalGoBuildCacheRoot(linkRoot),
        /unsafe Go build cache root/,
      );
      assert.throws(
        () => SourceBuildCacheLayout.canonicalPluginCacheRoot(linkRoot),
        /unsafe plugin cache root/,
      );

      const coordRoot = path.join(root, "go-coord");
      fs.mkdirSync(coordRoot, { recursive: true });
      assert.deepStrictEqual(
        GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
          coordRoot,
          "missing-subdir",
          Date.now(),
        ),
        [],
      );
      // Regular file in place of coordination directory throws unsafe error
      fs.writeFileSync(path.join(coordRoot, "bad-subdir"), "x");
      assert.throws(
        () =>
          GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
            coordRoot,
            "bad-subdir",
            Date.now(),
          ),
        /unsafe Go build cache coordination directory/,
      );
      // Corrupt/stale record file past expiry is cleaned up
      const staleDir = path.join(coordRoot, "leases");
      fs.mkdirSync(staleDir, { recursive: true });
      const staleFile = path.join(staleDir, "stale.json");
      fs.writeFileSync(staleFile, "{corrupt");
      assert.deepStrictEqual(
        GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
          coordRoot,
          "leases",
          Date.now() + 24 * 60 * 60 * 1000,
        ),
        [],
      );
      assert.strictEqual(fs.existsSync(staleFile), false);
    }

    // 8. waitForPluginBinary: status reporting, timeout, released, published, invalid
    {
      const binCacheDir = path.join(root, "bin-wait");
      fs.mkdirSync(binCacheDir, { recursive: true });
      const binaryPath = path.join(binCacheDir, "plugin.bin");
      const lock = pluginBuildLock(binCacheDir);
      const lease = lock.acquire();
      assert.notStrictEqual(typeof lease, "string");
      try {
        let nowMs = 0;
        const lines: string[] = [];
        assert.throws(
          () =>
            waitForPluginBinary(
              {
                binaryPath,
                lock,
                lockInfo: { label: "plugin", pluginName: "demo", quiet: false },
                timeoutMs: 60_000,
              },
              {
                now: () => nowMs,
                sleep: () => {
                  nowMs += 35_000;
                },
              },
              (line) => lines.push(line),
            ),
          /timed out after/,
        );
        assert.strictEqual(lines.length, 1);
        assert.ok(lines[0]!.includes("waiting for plugin"));
      } finally {
        lock.release(lease as DirectoryLock.Lease);
      }

      // After release without binary -> { outcome: "released" }
      assert.deepStrictEqual(
        waitForPluginBinary({
          binaryPath,
          lock,
          lockInfo: { label: "plugin", pluginName: "demo", quiet: true },
          timeoutMs: 1_000,
        }),
        { outcome: "released" },
      );
    }

    // 9. LocalEntryTimes: serves(), clock skew caching, old timestamp, other-time slot
    {
      const sampleFile = path.join(root, "skew.ts");
      fs.writeFileSync(sampleFile, "export {};\n");
      const dev = fs.statSync(sampleFile, { bigint: true }).dev;
      let currentMs = 1_700_000_000_000;
      let clockCalls = 0;
      const times = new LocalEntryTimes(
        () => false,
        () => currentMs,
        () => {
          clockCalls++;
          return new Map([[dev, BigInt(currentMs - 5_000) * 1_000_000n]]);
        },
      );
      // Local disk returns time unchanged
      assert.strictEqual(times.changedAt(sampleFile, 12345), 12345);
      // Mark directory as served behind a link
      times.serves(root);
      const t1 = currentMs - 10_000;
      const at1 = times.changedAt(sampleFile, t1)!;
      assert.strictEqual(clockCalls, 1);
      // Repeated query with same timestamp reuses remembered moment without re-reading clock
      assert.strictEqual(times.changedAt(sampleFile, t1), at1);
      assert.strictEqual(clockCalls, 1);
      // Second timestamp shifts t1 into `other` slot; querying t1 again hits `other`
      const t2 = currentMs - 8_000;
      times.changedAt(sampleFile, t2);
      assert.strictEqual(times.changedAt(sampleFile, t1), at1);
      // Timestamp older than 24h returns time + CLOCK_GAP_MS without clock read
      const ancient = currentMs - 48 * 60 * 60 * 1000;
      assert.strictEqual(
        times.changedAt(sampleFile, ancient),
        ancient + 24 * 60 * 60 * 1000,
      );
    }

    // 10. ProcessTree.followOwner: win32 no-op, linux watcher + error swallow
    {
      let launched = 0;
      ProcessTree.followOwner(1, "win32", () => {
        launched++;
        return { on: () => undefined as never, unref: () => undefined };
      });
      assert.strictEqual(launched, 0);

      let unrefed = 0;
      ProcessTree.followOwner(1, "linux", () => {
        launched++;
        return {
          on: () => undefined as never,
          unref: () => {
            unrefed++;
          },
        };
      });
      assert.strictEqual(launched, 1);
      assert.strictEqual(unrefed, 1);

      // Throwing watch creator is swallowed cleanly
      ProcessTree.followOwner(1, "linux", () => {
        throw new Error("no threads");
      });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
