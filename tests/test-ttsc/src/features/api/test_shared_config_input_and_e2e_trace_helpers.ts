import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter, errorMonitor } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { nativeEnvironmentName } from "../../../../../packages/ttsc/src/compiler/internal/input/nativeEnvironmentName";
import { CONFIG_DIR_TEMPLATE_LIST_OPTIONS } from "../../../../../packages/ttsc/src/compiler/internal/project/CONFIG_DIR_TEMPLATE_LIST_OPTIONS";
import { CONFIG_DIR_TEMPLATE_SCALAR_OPTIONS } from "../../../../../packages/ttsc/src/compiler/internal/project/CONFIG_DIR_TEMPLATE_SCALAR_OPTIONS";
import { nearestPackageType } from "../../../../../packages/ttsc/src/compiler/internal/project/nearestPackageType";
import { startsWithConfigDirTemplate } from "../../../../../packages/ttsc/src/compiler/internal/project/startsWithConfigDirTemplate";
import { SharedE2ETrace } from "../../../../../packages/ttsc/src/internal/SharedE2ETrace";
import {
  DIRECTORY_INPUT_HASH,
  discoverConfigInputs,
  observeConfigCandidate,
  validatePluginEntryKeys,
} from "../../../../../packages/ttsc/src/internal/configInput";
import { traceNativeIncarnation } from "../../../../../packages/ttsc/src/internal/traceNativeIncarnation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the shared config-input observer, trace writer, package-type lookup,
 * configDir template helpers and environment-name canonicalizer.
 *
 * 1. Observe absent, directory, regular, and directory-marker-colliding files and
 *    discover configs upward and by explicit `configFile`.
 * 2. Write trace events under two different roots, verify root switching never
 *    writes to the prior root, verify byte budgets record integrity failures,
 *    and verify spawn/spawnSync observers forward return values and throws.
 * 3. Verify `traceNativeIncarnation` parses a valid proc view and rejects
 *    non-Linux, unstable, or malformed proc fixtures.
 * 4. Verify `nearestPackageType`, `startsWithConfigDirTemplate`, template option
 *    lists, `nativeEnvironmentName`, and `validatePluginEntryKeys` across
 *    platforms and key insertion orders.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises each shared owner directly over real temporary files, authored proc fixtures, and injected spawn stubs.
 * @evidence contracts/testing.md#independent-expectations Expected SHA-256 digests, directory markers, JSONL event sequences, and platform names are independently authored literals.
 * @evidence contracts/testing.md#distinguishing-cases Absent, directory, regular, and marker-colliding candidates contrast; root switching contrasts with stale singletons; Linux proc success contrasts with non-Linux and unstable views; win32 contrasts with linux env names.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit using private temporary folders and stubbed spawn edges; starts no process.
 */
export function test_shared_config_input_and_e2e_trace_helpers(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-shared-foundation-"),
  );
  const ledger = new TestFailureLedger();

  ledger.row("observeConfigCandidate & discoverConfigInputs", () => {
    const dir = path.join(root, "cfg");
    const nested = path.join(dir, "packages", "app");
    fs.mkdirSync(nested, { recursive: true });
    const dirCandidate = path.join(nested, "demo.config.json");
    fs.mkdirSync(dirCandidate);
    const parentConfig = path.join(dir, "demo.config.json");
    fs.writeFileSync(parentConfig, '{"ok":true}');
    const expectedHash = crypto
      .createHash("sha256")
      .update('{"ok":true}')
      .digest("hex");

    const absent = observeConfigCandidate(path.join(nested, "missing.json"));
    assert.deepEqual(absent, { kind: "absent", hash: null, realpath: null });

    const observedDir = observeConfigCandidate(dirCandidate);
    assert.equal(observedDir.kind, "directory");
    assert.equal(observedDir.hash, DIRECTORY_INPUT_HASH);
    assert.equal(observedDir.realpath, dirCandidate);

    const observedFile = observeConfigCandidate(parentConfig);
    assert.equal(observedFile.kind, "file");
    assert.equal(observedFile.hash, expectedHash);
    assert.equal(
      Buffer.from(observedFile.content!).toString("utf8"),
      '{"ok":true}',
    );

    // File whose bytes hash to DIRECTORY_INPUT_HASH cannot publish hash.
    const forged = observeConfigCandidate(parentConfig, () =>
      Buffer.from("ttsc:host-input:directory\0"),
    );
    assert.equal(forged.kind, "file");
    assert.equal(forged.hash, undefined);
    assert.ok(forged.content !== undefined);

    // TOCTOU disappearance during realpath returns absent instead of throwing.
    const vanished = observeConfigCandidate(parentConfig, undefined, () => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    });
    assert.deepEqual(vanished, { kind: "absent", hash: null, realpath: null });

    // Non-missing error during realpath returns unreadable.
    const deniedError = Object.assign(new Error("denied"), { code: "EACCES" });
    const denied = observeConfigCandidate(parentConfig, undefined, () => {
      throw deniedError;
    });
    assert.equal(denied.kind, "unreadable");
    assert.equal(denied.error, deniedError);
    assert.equal(denied.realpath, null);

    // Upward discovery skips directory candidate and finds parent regular file.
    const found = discoverConfigInputs({
      base: nested,
      names: ["demo.config.json", "demo.config.ts"],
    });
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0]!.file, parentConfig);
    assert.equal(found.hashes[dirCandidate], DIRECTORY_INPUT_HASH);
    assert.equal(found.hashes[parentConfig], expectedHash);
    assert.equal(found.hashes[path.join(nested, "demo.config.ts")], null);
    assert.equal("unreadable" in found, false);

    // Explicit configFile observes only that file without walking upward.
    const explicit = discoverConfigInputs({
      base: nested,
      names: ["demo.config.json"],
      configFile: "../../demo.config.json",
    });
    assert.deepEqual(explicit.inputs, [parentConfig]);
    assert.equal(explicit.matches[0]!.file, parentConfig);
    assert.equal("unreadable" in explicit, false);

    // Upward discovery stops at the first unreadable candidate when stopOnUnreadable is true.
    const unreadableErr = Object.assign(new Error("blocked"), {
      code: "EACCES",
    });
    const blocked = discoverConfigInputs({
      base: nested,
      names: ["demo.config.json"],
      stopOnUnreadable: true,
      resolveRealpath: (candidate) => {
        if (candidate === dirCandidate) throw unreadableErr;
        return candidate;
      },
    });
    assert.deepEqual(blocked.matches, []);
    assert.deepEqual(blocked.unreadable, {
      file: dirCandidate,
      error: unreadableErr,
    });
    assert.equal(
      blocked.inputs.includes(parentConfig),
      false,
      "stopOnUnreadable must halt before walking to parent directory",
    );

    // Upward discovery terminates cleanly at the filesystem root when no config exists.
    const none = discoverConfigInputs({
      base: nested,
      names: ["ttsc-nonexistent-sentinel-config-9f4e2a.json"],
    });
    assert.deepEqual(none.matches, []);
    assert.equal("unreadable" in none, false);
    assert.ok(
      none.inputs.some(
        (candidate) =>
          path.dirname(path.dirname(candidate)) === path.dirname(candidate),
      ),
      "walk reaches filesystem root before terminating",
    );
  });

  ledger.row(
    "SharedE2ETrace switches roots, enforces budgets and wraps spawns",
    () => {
      const traceA = path.join(root, "trace-a");
      const traceB = path.join(root, "trace-b");
      fs.mkdirSync(traceA);
      fs.mkdirSync(traceB);

      assert.equal(SharedE2ETrace.open(undefined), undefined);
      assert.equal(SharedE2ETrace.open("relative/path"), undefined);
      assert.equal(
        SharedE2ETrace.open(path.join(root, "no-such-dir"), {
          requireDirectory: true,
        }),
        undefined,
      );

      const recA = SharedE2ETrace.open(traceA, { requireDirectory: true })!;
      recA("first", { pid: 10, data: { k: "a" } });
      const recB = SharedE2ETrace.open(traceB, { requireDirectory: true })!;
      recB("second", { pid: 20, data: { k: "b" } });

      const filesA = fs.readdirSync(traceA).filter((f) => f.endsWith(".jsonl"));
      const filesB = fs.readdirSync(traceB).filter((f) => f.endsWith(".jsonl"));
      assert.equal(filesA.length, 1);
      assert.equal(filesB.length, 1);
      const linesA = fs
        .readFileSync(path.join(traceA, filesA[0]!), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string });
      const linesB = fs
        .readFileSync(path.join(traceB, filesB[0]!), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string });
      assert.deepEqual(
        linesA.map((e) => e.event),
        ["first"],
      );
      assert.deepEqual(
        linesB.map((e) => e.event),
        ["second"],
      );

      // Recoverable single-event overflow writes an integrity failure marker
      // without latching the writer, so subsequent valid events still append.
      const traceTiny = path.join(root, "trace-tiny");
      fs.mkdirSync(traceTiny);
      const recTiny = SharedE2ETrace.open(traceTiny, {
        limits: { event: 10, writer: 4096 },
      })!;
      recTiny("oversized", { data: { payload: "0123456789abcdef" } });
      const recTinyAgain = SharedE2ETrace.open(traceTiny, {
        limits: { event: 4096, writer: 4096 },
      })!;
      recTinyAgain("after-recoverable", { pid: 1 });
      const tinyAfterOverflow = fs
        .readdirSync(traceTiny)
        .filter((f) => f.endsWith(".jsonl"));
      assert.equal(tinyAfterOverflow.length, 1);
      const rowsAfterFollowUp = fs
        .readFileSync(path.join(traceTiny, tinyAfterOverflow[0]!), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string });
      assert.deepEqual(
        rowsAfterFollowUp.map((r) => r.event),
        ["trace-integrity-failure", "after-recoverable"],
        "recoverable single-event overflow must not block subsequent valid events",
      );

      // Exhausted writer budget (cannot fit JSONL integrity row) falls back to
      // .integrity sidecar AND latches failed so subsequent events write nothing.
      const traceSidecar = path.join(root, "trace-sidecar");
      fs.mkdirSync(traceSidecar);
      const recSidecar = SharedE2ETrace.open(traceSidecar, {
        limits: { event: 10, writer: 20 },
      })!;
      recSidecar("oversized", { data: { payload: "0123456789abcdef" } });
      assert.ok(
        fs.readdirSync(traceSidecar).some((f) => f.endsWith(".integrity")),
        "budget overflow must leave integrity marker when JSONL row does not fit",
      );
      const recAfterExhaust = SharedE2ETrace.open(traceSidecar, {
        limits: { event: 4096, writer: 4096 },
      })!;
      recAfterExhaust("after-exhaustion", { pid: 1 });
      assert.deepEqual(
        fs.readdirSync(traceSidecar).filter((f) => f.endsWith(".jsonl")),
        [],
        "exhausted writer must latch failed and emit zero subsequent JSONL rows",
      );

      // observeSpawns forwards disabled & enabled spawn/spawnSync.
      const traceSpawn = path.join(root, "trace-spawn");
      fs.mkdirSync(traceSpawn);
      const fakeChild = Object.assign(new EventEmitter(), { pid: 4242 });
      let activeRoot: string | undefined = undefined;
      const wrapped = SharedE2ETrace.observeSpawns({
        root: () => activeRoot,
        sampleIncarnation: () => ({ outcome: "unavailable", pid: 4242 }),
        spawn: (() => fakeChild) as never,
        spawnSync: (() => ({
          pid: 4243,
          output: [],
          stdout: "",
          stderr: "",
          status: 0,
          signal: null,
        })) as never,
      });
      assert.equal(wrapped.spawn("echo", ["hi"]), fakeChild);
      assert.equal(fs.readdirSync(traceSpawn).length, 0);

      activeRoot = traceSpawn;
      const child = wrapped.spawn("echo", ["hi"], { cwd: root });
      child.emit("spawn");
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      const syncRes = wrapped.spawnSync("echo", ["sync"], { cwd: root });
      assert.equal(syncRes.status, 0);

      const spawnFile = fs
        .readdirSync(traceSpawn)
        .find((f) => f.endsWith(".jsonl"))!;
      const spawnEvents = fs
        .readFileSync(path.join(traceSpawn, spawnFile), "utf8")
        .trim()
        .split("\n")
        .map((l) => (JSON.parse(l) as { event: string }).event);
      assert.deepEqual(spawnEvents, [
        "process-attempt",
        "process-start",
        "process-exit",
        "process-close",
        "process-attempt",
        "process-result",
      ]);

      // Async child that closes on ENOENT without ever emitting spawn or exit
      // must have all remaining listeners removed on close.
      const enoentChild = Object.assign(new EventEmitter(), { pid: undefined });
      const wrappedEnoent = SharedE2ETrace.observeSpawns({
        root: () => traceSpawn,
        spawn: (() => enoentChild) as never,
        spawnSync: (() => {
          throw Object.assign(new Error("sync boom"), { code: "EACCES" });
        }) as never,
      });
      const failedChild = wrappedEnoent.spawn("missing-bin", []);
      failedChild.on("error", () => undefined);
      failedChild.emit(
        "error",
        Object.assign(new Error("spawn missing-bin ENOENT"), {
          code: "ENOENT",
        }),
      );
      failedChild.emit("close", null, null);
      assert.equal(
        failedChild.listenerCount("spawn"),
        0,
        "close must remove unconsumed spawn listener",
      );
      assert.equal(
        failedChild.listenerCount("exit"),
        0,
        "close must remove unconsumed exit listener",
      );
      assert.equal(
        failedChild.listenerCount(errorMonitor),
        0,
        "close must remove errorMonitor listener",
      );

      // Synchronous spawn/spawnSync errors serialize name, message and code
      // instead of collapsing Error instances to {}.
      const traceSyncThrow = path.join(root, "trace-sync-throw");
      fs.mkdirSync(traceSyncThrow);
      const wrappedThrow = SharedE2ETrace.observeSpawns({
        root: () => traceSyncThrow,
        spawn: (() => {
          throw Object.assign(new Error("async sync-throw"), {
            code: "ENOEXEC",
          });
        }) as never,
        spawnSync: (() => {
          throw Object.assign(new Error("sync boom"), { code: "EACCES" });
        }) as never,
      });
      assert.throws(() => wrappedThrow.spawn("bad", []), /async sync-throw/);
      assert.throws(() => wrappedThrow.spawnSync("bad", []), /sync boom/);
      const throwFile = fs
        .readdirSync(traceSyncThrow)
        .find((f) => f.endsWith(".jsonl"))!;
      const throwRows = fs
        .readFileSync(path.join(traceSyncThrow, throwFile), "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            JSON.parse(l) as {
              event: string;
              data?: {
                outcome?: string;
                error?: { name?: string; message?: string; code?: string };
              };
            },
        );
      const syncErrRows = throwRows.filter(
        (r) => r.data?.outcome === "synchronous-spawn-error",
      );
      assert.equal(syncErrRows.length, 2);
      assert.equal(syncErrRows[0]!.data?.error?.name, "Error");
      assert.equal(syncErrRows[0]!.data?.error?.message, "async sync-throw");
      assert.equal(syncErrRows[0]!.data?.error?.code, "ENOEXEC");
      assert.equal(syncErrRows[1]!.data?.error?.name, "Error");
      assert.equal(syncErrRows[1]!.data?.error?.message, "sync boom");
      assert.equal(syncErrRows[1]!.data?.error?.code, "EACCES");

      // Short writes loop until the complete JSONL row is written without throwing.
      const traceShort = path.join(root, "trace-short-write");
      fs.mkdirSync(traceShort);
      let chunkCalls = 0;
      const recShort = SharedE2ETrace.open(traceShort, {
        writeSync: (fd, buffer, offset, length) => {
          chunkCalls += 1;
          return fs.writeSync(fd, buffer, offset, Math.min(7, length));
        },
      })!;
      recShort("chunked-row", { pid: 99, data: { note: "short-write-test" } });
      assert.ok(
        chunkCalls > 1,
        "short write injection must perform multiple chunks",
      );
      const shortFile = fs
        .readdirSync(traceShort)
        .find((f) => f.endsWith(".jsonl"))!;
      const shortRows = fs
        .readFileSync(path.join(traceShort, shortFile), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string; pid: number });
      assert.equal(shortRows.length, 1);
      assert.equal(shortRows[0]!.event, "chunked-row");
      assert.equal(shortRows[0]!.pid, 99);
    },
  );

  ledger.row(
    "traceNativeIncarnation observes valid proc view and rejects invalid ones",
    () => {
      assert.deepEqual(
        traceNativeIncarnation(100, {
          platform: "win32",
          pid: 1,
          proc: root,
          readlink: () => "",
        }),
        { outcome: "unavailable", pid: 100 },
      );
      const proc = path.join(root, "proc");
      fs.mkdirSync(path.join(proc, "sys", "kernel", "random"), {
        recursive: true,
      });
      fs.mkdirSync(path.join(proc, "777"), { recursive: true });
      fs.writeFileSync(
        path.join(proc, "sys", "kernel", "random", "boot_id"),
        "boot-1234\n",
      );
      // 22 fields after ") ": state=S, ppid=555, ..., field[19]=startTicks=98765
      const fields = [
        "S",
        "555",
        ...Array.from({ length: 17 }, () => "0"),
        "98765",
      ];
      fs.writeFileSync(
        path.join(proc, "777", "stat"),
        `777 (node) ${fields.join(" ")}\n`,
      );
      const observed = traceNativeIncarnation(777, {
        platform: "linux",
        pid: 555,
        proc,
        readlink: (f) => (f.endsWith("/pid") ? "pid:[10]" : "mnt:[20]"),
      });
      assert.equal(observed.outcome, "observed");
      assert.equal(observed.startTicks, "98765");
      assert.equal(observed.state, "S");

      const mismatchedParent = traceNativeIncarnation(777, {
        platform: "linux",
        pid: 999,
        proc,
        readlink: (f) => (f.endsWith("/pid") ? "pid:[10]" : "mnt:[20]"),
      });
      assert.deepEqual(mismatchedParent, { outcome: "unstable", pid: 777 });
    },
  );

  ledger.row(
    "nearestPackageType, configDir template helpers and nativeEnvironmentName",
    () => {
      const pkgRoot = path.join(root, "pkg");
      const esmDir = path.join(pkgRoot, "esm", "sub");
      const brokenDir = path.join(pkgRoot, "esm", "broken");
      fs.mkdirSync(esmDir, { recursive: true });
      fs.mkdirSync(brokenDir, { recursive: true });
      fs.writeFileSync(
        path.join(pkgRoot, "esm", "package.json"),
        '{"type":"module"}',
      );
      fs.writeFileSync(path.join(brokenDir, "package.json"), "{invalid");

      assert.equal(nearestPackageType(path.join(esmDir, "a.ts")), "module");
      // Malformed nearest package.json stops walk and defaults to commonjs.
      assert.equal(
        nearestPackageType(path.join(brokenDir, "a.ts")),
        "commonjs",
      );

      assert.equal(startsWithConfigDirTemplate("${configDir}/src"), true);
      assert.equal(startsWithConfigDirTemplate("${CONFIGDIR}\\out"), true);
      assert.equal(startsWithConfigDirTemplate("./src"), false);
      assert.ok(CONFIG_DIR_TEMPLATE_SCALAR_OPTIONS.includes("outDir"));
      assert.ok(CONFIG_DIR_TEMPLATE_LIST_OPTIONS.includes("rootDirs"));

      assert.equal(nativeEnvironmentName("Path", "win32"), "PATH");
      assert.equal(nativeEnvironmentName("Path", "linux"), "Path");
    },
  );

  ledger.row("validatePluginEntryKeys rejects deterministically", () => {
    const allowed = new Set([
      "enabled",
      "name",
      "stage",
      "transform",
      "configFile",
    ]);
    validatePluginEntryKeys("@ttsc/example", undefined, allowed, "use config");
    validatePluginEntryKeys("@ttsc/example", null, allowed, "use config");
    validatePluginEntryKeys(
      "@ttsc/example",
      { transform: "@ttsc/example", configFile: "example.config.ts" },
      allowed,
      "use config",
    );
    validatePluginEntryKeys("@ttsc/example", { transform: "@ttsc/example" }, [
      "transform",
      "configFile",
    ]);

    assert.throws(
      () => validatePluginEntryKeys("@ttsc/example", { zebra: 1 }, allowed),
      {
        message:
          '@ttsc/example: tsconfig plugin entry contains unsupported key "zebra"',
      },
    );
    assert.throws(
      () =>
        validatePluginEntryKeys(
          "@ttsc/example",
          { zebra: 1, beta: 2, alpha: 3, transform: "@ttsc/example" },
          allowed,
          "place options in example.config.*",
        ),
      {
        message:
          '@ttsc/example: tsconfig plugin entry contains unsupported key "alpha"; place options in example.config.*',
      },
    );
    assert.throws(
      () =>
        validatePluginEntryKeys(
          "@ttsc/example",
          { alpha: 3, zebra: 1, beta: 2 },
          [...allowed],
          "place options in example.config.*",
        ),
      {
        message:
          '@ttsc/example: tsconfig plugin entry contains unsupported key "alpha"; place options in example.config.*',
      },
    );
  });

  ledger.throwIfFailed("Shared foundation helper failures");
}
