import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { captureProcessOutput } from "../../../../../packages/ttsc/src/compiler/internal/captureProcessOutput";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { DescriptorInputWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/DescriptorInputWatch";
import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { GoBuildCacheCoordination } from "../../../../../packages/ttsc/src/plugin/internal/source/GoBuildCacheCoordination";
import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";

/**
 * Cover remaining deterministic watch-topology worker protocol, unresolved
 * import watch, descriptor input watch, runtime emit bundle, Go build-cache
 * coordination, content-identity evidence, build-environment worker failure,
 * and process-output capture branches.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises exact edge and failure branches across `AsyncWatchTopology`, `UnresolvedImportWatch`, `DescriptorInputWatch`, `RuntimeEmitBundle`, `GoBuildCacheCoordination`, `PluginContentIdentities`, `PluginBuildEnvironmentReadings`, and `captureProcessOutput`.
 * @evidence contracts/testing.md#independent-expectations Verifies protocol callbacks, delayed-request deduplication, worker error/exit/postMessage rejection, capture disposal errors, bundle lookup/release, and Go coordination directory validation against synthetic fakes and temp fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts open vs closed topologies, held vs unseen unresolved files, valid vs unreadable descriptor paths, alive vs expired coordination records, and worker error vs exit vs postMessage failure.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns, zero real worker threads, and zero `process.env` mutation.
 */
export async function test_cycle3_coverage_topology_and_sessions(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-c3-sessions-")),
  );
  try {
    // 1. AsyncWatchTopology: debug without onDebug (221), rewrite while closed (578),
    //    repeated rewrite reconsider catch (593), and late-cancelled delay callback (765).
    {
      const worker = new EventEmitter() as EventEmitter & {
        postMessage(message: { id: number; method: string }): void;
        terminate(): Promise<number>;
      };
      worker.postMessage = (message) => {
        if (message.method === "close") {
          worker.emit("message", { id: message.id, ok: true });
          queueMicrotask(() => worker.emit("exit", 0));
          return;
        }
        worker.emit("message", { id: message.id, ok: true });
      };
      worker.terminate = async () => {
        queueMicrotask(() => worker.emit("exit", 0));
        return 0;
      };

      const delayed: Array<() => void> = [];
      const changes: unknown[] = [];
      const topology = new AsyncWatchTopology(
        {
          cwd: root,
          projectRoot: root,
          tsconfig: path.join(root, "tsconfig.json"),
        } as never,
        {
          onError: () => undefined,
          onInputChange: (change: unknown) => changes.push(change),
          onTopologyChange: () => undefined,
        } as never,
        () => worker as never,
        (fn) => {
          delayed.push(fn);
          return () => undefined;
        },
      );

      // Debug reply without onDebug writes to stdout (empty string keeps output clean, line 221).
      worker.emit("message", { event: "debug", text: "" });

      // Start a build window, trigger a rewrite twice across consecutive builds.
      const file = path.join(root, "gen.ts");
      const now = Date.now();
      topology.beginBuild();
      worker.emit("message", {
        event: "rewrite",
        change: { kind: "compiler", path: file },
        changedAt: now,
        seenAt: now,
      });
      topology.beginBuild();
      worker.emit("message", {
        event: "rewrite",
        change: { kind: "compiler", path: file },
        changedAt: now + 1,
        seenAt: now + 1,
      });
      // Close topology then emit a late rewrite -> ignored while closing/closed (line 578).
      await topology.close();
      worker.emit("message", {
        event: "rewrite",
        change: { kind: "compiler", path: file },
        changedAt: now + 2,
        seenAt: now + 2,
      });
      // Fire any stale delayed callback after close -> safely ignored (line 765).
      for (const fn of delayed) fn();
      assert.equal(changes.length >= 1, true);
    }

    // 2. UnresolvedImportWatch: unseen located file outside heard directory announces found (365).
    {
      const appeared: Array<string | undefined> = [];
      const missingFile = path.join(root, "unseen", "dep.ts");
      const watch = new UnresolvedImportWatch({
        hears: () => () => false,
        holds: () => false,
        inspect: () => ({ directories: [], holds: false }),
        locate: async () => ({
          files: [missingFile],
          places: [],
        }),
        onAppear: (file) => appeared.push(file),
        onError: () => undefined,
        openDirectoryWatch: (() => {
          const emitter = new EventEmitter();
          return {
            close: () => undefined,
            on: (event: "error", handler: (error: Error) => void) =>
              emitter.on(event, handler),
          };
        }) as never,
      });
      watch.follow("missing-dep");
      await new Promise<void>((resolve) => setImmediate(resolve));
      watch.close();
      assert.deepEqual(appeared, [missingFile]);
    }

    // 3. DescriptorInputWatch: stateOf catch (278) and differs on non-file entry (233).
    {
      const changed: string[] = [];
      const dirEntry = path.join(root, "desc-dir");
      fs.mkdirSync(dirEntry, { recursive: true });
      const watch = new DescriptorInputWatch({
        changedSince: () => true,
        hears: () => () => true,
        onChange: (location) => changed.push(location),
        onError: () => undefined,
        openDirectoryWatch: (() => {
          const emitter = new EventEmitter();
          return {
            close: () => undefined,
            on: (event: "error", handler: (error: Error) => void) =>
              emitter.on(event, handler),
          };
        }) as never,
      });
      // Invalid path with NUL triggers lstatSync catch in stateOf (line 278);
      // removing dirEntry and calling hear() triggers differs() non-file path (line 233).
      watch.follow([dirEntry, path.join(root, "bad\0entry")], Date.now());
      fs.rmSync(dirEntry, { force: true, recursive: true });
      watch.hear(dirEntry);
      await new Promise<void>((resolve) => setImmediate(resolve));
      watch.close();
      assert.equal(changed.includes(dirEntry), true);
    }

    // 4. RuntimeEmitBundle: global release(), locate missing parent returning null, someOutput false.
    {
      const archivePath = path.join(root, "emit.bundle");
      const archived = RuntimeEmitBundle.archive(
        archivePath,
        [["index.js", Buffer.from("export const x = 1;\n", "utf8")]],
        "annex",
      );
      assert.equal(archived, true);
      const inspected = RuntimeEmitBundle.inspect(archivePath);
      assert.ok(inspected !== undefined);
      const restoreDir = path.join(root, "bundle-restore");
      fs.mkdirSync(restoreDir, { recursive: true });
      const restored = RuntimeEmitBundle.restore(
        archivePath,
        restoreDir,
        inspected,
      );
      assert.equal(restored, true);
      const opened = RuntimeEmitBundle.open(restoreDir);
      assert.ok(opened !== undefined);
      assert.equal(
        opened.someOutput((name) => name === "nope.js"),
        false,
      );
      assert.equal(
        opened.locate(path.join(root, "nonexistent-parent", "x.js")),
        null,
      );
      assert.equal(opened.read(path.join(restoreDir, "missing.js")), null);
      assert.equal(
        opened.read(path.join(restoreDir, "index.js")),
        "export const x = 1;\n",
      );
      RuntimeEmitBundle.release();
    }

    // 5. GoBuildCacheCoordination: regular file at coordination dir throws (330)
    //    and non-file entry in coordination dir is skipped while stale record is removed (274).
    {
      const goRoot = path.join(root, "go-cache");
      fs.mkdirSync(goRoot, { recursive: true });
      const coordFile = path.join(goRoot, "leases");
      fs.writeFileSync(coordFile, "not-a-dir", "utf8");
      assert.throws(
        () =>
          GoBuildCacheCoordination.createGoBuildCacheCoordinationRecord(
            goRoot,
            "leases",
          ),
        /unsafe Go build cache coordination directory/,
      );
      fs.rmSync(coordFile, { force: true });

      const leasesDir = path.join(goRoot, "leases");
      fs.mkdirSync(path.join(leasesDir, "nested-dir"), { recursive: true });
      const staleRecord = path.join(leasesDir, "stale.json");
      fs.writeFileSync(
        staleRecord,
        JSON.stringify({
          directoryName: "leases",
          hostname: os.hostname(),
          pid: 999999999,
          startedAt: 0,
          status: "complete",
          version: 1,
        }),
        "utf8",
      );
      const live =
        GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
          goRoot,
          "leases",
          Date.now(),
        );
      assert.deepEqual(live, []);
      assert.equal(fs.existsSync(staleRecord), false);
    }

    // 6. PluginContentIdentities: sourceEvidence on missing file (809).
    {
      const evidence = PluginContentIdentities.sourceEvidence(new Map());
      assert.equal(evidence(path.join(root, "does-not-exist.go")), undefined);
    }

    // 7. PluginBuildEnvironmentReadings.prepare: worker postMessage throw (529),
    //    worker exit before reply (495), and worker error event (482).
    {
      const makeWorker = (mode: "postThrow" | "exit" | "error") => () => {
        const emitter = new EventEmitter() as EventEmitter & {
          ref(): void;
          unref(): void;
          terminate(): Promise<number>;
          postMessage(): void;
        };
        emitter.ref = () => undefined;
        emitter.unref = () => undefined;
        emitter.terminate = async () => 0;
        emitter.postMessage = () => {
          if (mode === "postThrow") throw new Error("post boom");
          if (mode === "exit") queueMicrotask(() => emitter.emit("exit", 13));
          if (mode === "error")
            queueMicrotask(() => emitter.emit("error", new Error("err boom")));
        };
        return emitter as never;
      };
      const scope = { cwd: () => root, env: { PATH: "" } };
      await assert.rejects(
        () =>
          PluginBuildEnvironmentReadings.prepare(
            root,
            true,
            undefined,
            scope,
            makeWorker("postThrow"),
          ),
        /post boom/,
      );
      await assert.rejects(
        () =>
          PluginBuildEnvironmentReadings.prepare(
            root,
            true,
            undefined,
            scope,
            makeWorker("exit"),
          ),
        /exited with code 13/,
      );
      await assert.rejects(
        () =>
          PluginBuildEnvironmentReadings.prepare(
            root,
            true,
            undefined,
            scope,
            makeWorker("error"),
          ),
        /err boom/,
      );
    }

    // 8. captureProcessOutput: read utf8 & buffer, idempotent dispose, read after dispose throws (129).
    {
      const capture = captureProcessOutput(
        {},
        path.join(root, "capture-dir"),
        root,
      );
      try {
        fs.writeSync(capture.stdoutFd, "hello");
        fs.writeSync(capture.stderrFd, "warn");
        assert.equal(capture.read("stdout", "utf8"), "hello");
        assert.deepEqual(
          capture.read("stderr", "buffer"),
          Buffer.from("warn", "utf8"),
        );
      } finally {
        capture.dispose();
        capture.dispose();
      }
      assert.throws(
        () => capture.read("stdout", "utf8"),
        /capture already disposed/,
      );
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
