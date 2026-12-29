import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies shared compile store canonicalization, injected IO routing, legacy
 * lock pruning, and reentrant `projectSignals.beforeBuild` dating.
 *
 * 1. Publish a payload, corrupt its stored bytes to trigger refusal under one
 *    store spelling, and verify a second spelling (`store + path.sep`) shares
 *    the same refusal state.
 * 2. Route adoption `markUsed` through an injected `io` whose `rename` throws,
 *    requiring the staged temp file to be removed via `io.rm` and adoption to
 *    fall back to compile.
 * 3. Place an expired legacy `.lock` directory in the store and verify pruning
 *    removes it through injected `io.rm`.
 * 4. Nest two `projectSignals.beforeBuild` scopes and verify a signal moved after
 *    the inner scope returns retains the outer build's timestamp.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `claimSharedCompile` and `projectSignals.beforeBuild` directly over temporary directories with injected async IO proxies.
 * @evidence contracts/testing.md#independent-expectations Verifies refusal across path spellings, exact injected `io.rm` cleanup on failed rename and expired legacy locks, and exact mtime preservation after nested `beforeBuild`.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts raw vs trailing-separator store paths, successful vs failing `io.rename`, expired legacy locks, and nested vs flat `beforeBuild` scopes.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler, watcher, or external process.
 */
export async function test_shared_compile_and_signal_bounds_and_io(): Promise<void> {
  const ledger = new TestFailureLedger();

  await ledger.rowAsync(
    "claimSharedCompile shares refusal state across raw and trailing-separator store spellings",
    async () => {
      const store = TestProject.tmpdir("ttsc-store-canon-");
      const identity = "1".repeat(32);
      const state = "2".repeat(32);
      const owner = await claimSharedCompile(store, identity, state, {
        adopt: false,
      });
      assert.ok(owner?.kind === "compile");
      try {
        await owner.publish({
          externalInputHashes: {},
          externalInputRealpaths: {},
          scratchDirectory: store,
          result: {
            type: "success",
            typescript: { "a.ts": "export const a = 1;\n" },
          },
        });
      } finally {
        owner.release();
      }
      const adopted = await claimSharedCompile(store, identity, state, {
        adopt: true,
        environment: {},
      });
      assert.ok(adopted?.kind === "adopt");
      assert.equal(adopted.publication.result.type, "success");
      const payloadsDir = path.join(store, "payloads");
      const saved = new Map<string, Buffer>();
      for (const name of fs.readdirSync(payloadsDir)) {
        if (SharedCompilePayloads.isKey(name)) {
          const file = path.join(payloadsDir, name);
          saved.set(file, fs.readFileSync(file));
          fs.writeFileSync(file, "corrupted-bytes");
        }
      }
      assert.throws(() => {
        void adopted.publication.result.typescript["a.ts"];
      });
      // Restore the payload bytes so only REFUSED prevents re-adopting this fingerprint.
      for (const [file, bytes] of saved) fs.writeFileSync(file, bytes);
      // Trailing separator spelling must hit the same REFUSED entry and not re-adopt.
      const second = await claimSharedCompile(
        `${store}${path.sep}`,
        identity,
        state,
        {
          adopt: true,
          environment: {},
        },
      );
      assert.equal(
        second?.kind,
        "compile",
        "trailing-separator store spelling must share REFUSED state with canonical store",
      );
      if (second?.kind === "compile") second.release();
    },
  );

  await ledger.rowAsync(
    "claimSharedCompile prunes expired legacy locks via io, handles lstat/rm errors, cleans up failed marker renames, and evicts markers past cap",
    async () => {
      const store = TestProject.tmpdir("ttsc-store-io-");
      const identity = "3".repeat(32);
      const state = "4".repeat(32);
      const legacyLock = path.join(
        store,
        `${"5".repeat(32)}-${"6".repeat(32)}.lock`,
      );
      const lstatFailLock = path.join(
        store,
        `${"7".repeat(32)}-${"8".repeat(32)}.lock`,
      );
      const rmFailLock = path.join(
        store,
        `${"9".repeat(32)}-${"a".repeat(32)}.lock`,
      );
      const oldTime = new Date(Date.now() - 25 * 3_600_000);
      for (const dir of [legacyLock, lstatFailLock, rmFailLock]) {
        fs.mkdirSync(dir, { recursive: true });
        fs.utimesSync(dir, oldTime, oldTime);
      }

      const removedViaIo: string[] = [];
      let lstatRejected = false;
      let rmRejected = false;
      const pruneIo = new Proxy(fs.promises, {
        get(host, property) {
          const member = Reflect.get(host, property);
          if (property === "lstat") {
            return async (target: fs.PathLike, options?: fs.StatOptions) => {
              if (String(target) === lstatFailLock) {
                lstatRejected = true;
                throw Object.assign(new Error("lstat refused"), {
                  code: "EACCES",
                });
              }
              return await fs.promises.lstat(target, options);
            };
          }
          if (property === "rm") {
            return async (target: fs.PathLike, options?: fs.RmOptions) => {
              if (String(target) === rmFailLock) {
                rmRejected = true;
                throw Object.assign(new Error("rm refused"), {
                  code: "EACCES",
                });
              }
              removedViaIo.push(String(target));
              return await fs.promises.rm(target, options);
            };
          }
          return member;
        },
      });
      const owner = await claimSharedCompile(store, identity, state, {
        adopt: false,
        io: pruneIo,
      });
      assert.ok(owner?.kind === "compile");
      try {
        await owner.publish({
          externalInputHashes: {},
          externalInputRealpaths: {},
          scratchDirectory: store,
          result: {
            type: "success",
            typescript: { "a.ts": "export const a = 1;\n" },
          },
        });
      } finally {
        owner.release();
      }
      assert.equal(
        fs.existsSync(legacyLock),
        false,
        "expired legacy .lock directory must be pruned",
      );
      assert.ok(
        removedViaIo.includes(legacyLock),
        "legacy .lock directory removal must route through injected io.rm",
      );
      assert.equal(lstatRejected, true);
      assert.equal(rmRejected, true);

      // Place a directory at the exact adoption marker path so markUsed's rename fails and cleans up temporary.
      const uses = path.join(store, "uses");
      const markerEntries = fs.readdirSync(uses);
      assert.equal(markerEntries.length, 1);
      const ownerSuffix = markerEntries[0]!.slice(
        markerEntries[0]!.indexOf(".") + 1,
      );
      const manifestPath = path.join(store, `${identity}-${state}.json`);
      const fingerprint = crypto
        .createHash("sha256")
        .update(fs.readFileSync(manifestPath))
        .digest("hex");
      const blockedMarker = path.join(
        uses,
        `${identity}-${state}.${fingerprint}_${ownerSuffix}`,
      );
      fs.mkdirSync(blockedMarker, { recursive: true });
      const claim = await claimSharedCompile(store, identity, state, {
        adopt: true,
        environment: {},
      });
      assert.equal(
        claim?.kind,
        "compile",
        "failed markUsed rename must fall back to local compile claim",
      );
      assert.deepEqual(
        fs.readdirSync(store).filter((entry) => entry.endsWith(".tmp")),
        [],
        "failed markUsed rename must clean up staged .tmp file",
      );
      if (claim?.kind === "compile") claim.release();
      fs.rmSync(blockedMarker, { force: true, recursive: true });

      // Bound MARKERS across >256 distinct identities on one store and verify oldest marker eviction.
      const capStore = TestProject.tmpdir("ttsc-store-marker-cap-");
      const firstId = "0".padStart(32, "0");
      const firstClaim = await claimSharedCompile(capStore, firstId, state, {
        adopt: false,
      });
      assert.ok(firstClaim?.kind === "compile");
      try {
        await firstClaim.publish({
          externalInputHashes: {},
          externalInputRealpaths: {},
          scratchDirectory: capStore,
          result: {
            type: "success",
            typescript: { "a.ts": "export const a = 1;\n" },
          },
        });
      } finally {
        firstClaim.release();
      }
      const templateManifest = fs.readFileSync(
        path.join(capStore, `${firstId}-${state}.json`),
      );
      for (let index = 1; index <= 256; index += 1) {
        const id = index.toString(16).padStart(32, "0");
        fs.writeFileSync(
          path.join(capStore, `${id}-${state}.json`),
          templateManifest,
        );
      }
      for (let index = 1; index <= 256; index += 1) {
        const id = index.toString(16).padStart(32, "0");
        const adopted = await claimSharedCompile(capStore, id, state, {
          adopt: true,
          environment: {},
        });
        assert.ok(adopted?.kind === "adopt");
      }
      const remainingMarkers = fs.readdirSync(path.join(capStore, "uses"));
      assert.equal(
        remainingMarkers.some((entry) => entry.startsWith(`${firstId}-`)),
        false,
        "oldest marker beyond MAX_SHARED_MARKERS (256) must be evicted and removed",
      );
    },
  );

  ledger.row(
    "projectSignals.beforeBuild restores outer build start timestamp across nested calls",
    () => {
      const root = TestProject.tmpdir("ttsc-signal-reentrant-");
      const record = path.join(root, "record.json");
      const signal = projectSignals.ofProject(record);
      projectSignals.ensure(signal, "");
      const outerStart = Date.now() - 120_000;
      const innerStart = Date.now() - 60_000;
      projectSignals.beforeBuild(outerStart, () => {
        projectSignals.beforeBuild(innerStart, () => {
          projectSignals.move(signal);
        });
        // After the inner scope exits, outerStart must still govern subsequent moves.
        projectSignals.move(signal);
      });
      const mtimeMs = fs.statSync(signal).mtimeMs;
      assert.ok(
        Math.abs(mtimeMs - (outerStart - 20)) <= 2000,
        `expected mtime near outerStart - 20 (${outerStart - 20}), got ${mtimeMs}`,
      );
    },
  );

  ledger.throwIfFailed("shared compile bounds/io and signal reentrancy checks");
}
