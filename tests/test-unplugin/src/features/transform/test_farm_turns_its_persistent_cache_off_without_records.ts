import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { fallbackToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectory";
import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { farmPersistentCacheWithoutRecords } from "../../../../../packages/unplugin/src/core/farm/farmPersistentCacheWithoutRecords";
import { farmRecordFallback } from "../../../../../packages/unplugin/src/core/farm/farmRecordFallback";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Farm keeps its persistent cache where the adapter can write a
 * project record Farm accepts, and turns it off, once and with a warning, where
 * it can write none (samchon/ttsc#1480, samchon/ttsc#1942).
 *
 * Farm offers a JavaScript plugin no per-module opt-out of its persistent
 * cache, so a module handed over without its record was restored after a
 * restart whatever the types its output consulted did while Farm was stopped.
 * Its `config` hook can turn the cache off for the whole compile, measured on
 * Farm 1.7.11, and the adapter does so exactly when no record can exist: Farm
 * keeps its records below its root's `node_modules/.cache/ttsc/unplugin` like
 * every host, and in the same-volume fallback when that refuses.
 *
 * 1. Configure a root with nothing below it and verify the option stays enabled
 *    without writing into the project.
 * 2. Block a root's fallback with a file and verify its own record directory still
 *    keeps the cache; block that too, with a file at `node_modules`, and verify
 *    the cache turns off, stays off and warns once. Block the record directory
 *    of a root whose fallback is usable, and verify the fallback keeps the
 *    cache.
 * 3. Put a directory link at the root's `node_modules/.cache`, and one in the
 *    fallback ancestry. The probe and the record writer must refuse each
 *    without changing its destination.
 * 4. Verify a writable POSIX fallback directory without search or read permission
 *    is refused by both owners when the current user cannot use it.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls farmPersistentCacheWithoutRecords, prepareProjectRecordDirectory and fallbackToolDirectory on real roots; asserts the root's record directory or the fallback each preserves caching without touching the project, a root where both refuse disables caching, an already disabled cache stays disabled, and one warning names the root.
 * @evidence contracts/testing.md#independent-expectations A host cache cannot validate output without a writable project record. Exact preserved configuration and persistentCache false are independent consequences of that storage contract; no Farm host is launched.
 * @evidence contracts/testing.md#distinguishing-cases Covers an empty root, a blocked fallback with a usable record directory, a blocked record directory with a usable fallback, both blocked, repeated warnings, a linked `.cache`, linked fallback ancestors and POSIX record directories lacking effective traversal.
 * @evidence contracts/testing.md#execution-ownership The unit uses real project and temporary roots, passes the location of the fallback as a parameter and removes the links and its warning listener in finally. No Farm host starts.
 */
export async function test_farm_turns_its_persistent_cache_off_without_records(): Promise<void> {
  const config = { compilation: { persistentCache: { cacheDir: "x" } } };
  // The user's private state lies below a directory of the test's own.
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-farm-tmp-"),
  );
  const user = process.getuid?.();
  const locate = (root: string): string =>
    path.join(
      temporary,
      `ttsc-unplugin-sessions${user === undefined ? "" : `-${user}`}`,
      "hosts",
      createHash("sha256").update(root).digest("hex").slice(0, 32),
    );
  const session = {};
  const configure = <Config extends { root?: string }>(input: Config) =>
    farmPersistentCacheWithoutRecords(input, "/", session, (root) =>
      farmRecordFallback(root, locate),
    );
  const kept = (root: string) =>
    assert.deepEqual(configure({ ...config, root }), { ...config, root });
  const off = (root: string) =>
    assert.deepEqual(configure({ ...config, root }), {
      compilation: { persistentCache: false },
      root,
    });
  // A file where `node_modules` belongs refuses the root's record directory.
  const blockRecordDirectory = (root: string) =>
    fs.writeFileSync(path.join(root, "node_modules"), "");

  const writable = TestProject.tmpdir("ttsc-unplugin-farm-writable-");
  kept(writable);
  assert.deepEqual(fs.readdirSync(writable), [], "the probe wrote nothing");

  const withFallback = TestProject.tmpdir("ttsc-unplugin-farm-fallback-");
  const warnings: Error[] = [];
  const listen = (warning: Error & { code?: string }) => {
    if (warning.code === "TTSC_PROJECT_RECORD_UNWRITABLE")
      warnings.push(warning);
  };
  const nowhere = TestProject.tmpdir("ttsc-unplugin-farm-blocked-");
  process.on("warning", listen);
  try {
    const usable = locate(withFallback);
    assert.equal(fallbackToolDirectory(withFallback, locate), usable);
    assert.deepEqual(
      fallbackToolDirectoryLocation(withFallback)?.split(path.sep).slice(-3),
      usable.split(path.sep).slice(-3),
      "the default location has the same name below the system directory",
    );

    // 2. The fallback refuses; the root's own record directory still serves.
    const unusable = locate(nowhere);
    assert.equal(fallbackToolDirectory(nowhere, locate), unusable);
    fs.mkdirSync(path.dirname(unusable), { mode: 0o700, recursive: true });
    fs.writeFileSync(unusable, "");
    kept(nowhere);
    blockRecordDirectory(nowhere);
    off(nowhere);
    const disabled = configure({ ...config, root: nowhere });
    assert.deepEqual(
      configure(disabled),
      disabled,
      "a cache already off stays off",
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(warnings.length, 1, "warned once");
    assert.ok(warnings[0]!.message.includes(nowhere), warnings[0]!.message);

    // The root's record directory refuses; the fallback serves.
    blockRecordDirectory(withFallback);
    kept(withFallback);

    // 3. A link at `.cache` is refused, not followed.
    const linkedRoot = TestProject.tmpdir("ttsc-unplugin-farm-linked-");
    const elsewhere = TestProject.tmpdir("ttsc-unplugin-farm-elsewhere-");
    fs.mkdirSync(path.join(linkedRoot, "node_modules"));
    const linkedCache = path.join(linkedRoot, "node_modules", ".cache");
    fs.symlinkSync(
      elsewhere,
      linkedCache,
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      assert.equal(prepareProjectRecordDirectory.available(linkedRoot), false);
      assert.throws(
        () =>
          prepareProjectRecordDirectory(
            path.join(hostToolDirectory(linkedRoot), PROJECT_RECORD_DIRECTORY),
          ),
        /unsafe project record directory/,
      );
      assert.deepEqual(fs.readdirSync(elsewhere), []);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(linkedCache);
      else fs.unlinkSync(linkedCache);
    }

    const hosts = path.dirname(usable);
    const parked = hosts + "-ordinary";
    const destination = path.join(temporary, "redirected");
    const foreignHost = path.join(destination, path.basename(usable));
    fs.mkdirSync(foreignHost, { recursive: true });
    fs.renameSync(hosts, parked);
    try {
      fs.symlinkSync(
        destination,
        hosts,
        process.platform === "win32" ? "junction" : "dir",
      );
      off(withFallback);
      assert.throws(
        () =>
          prepareProjectRecordDirectory(
            path.join(usable, PROJECT_RECORD_DIRECTORY),
            true,
          ),
        /unsafe private project record directory/,
      );
      assert.deepEqual(fs.readdirSync(foreignHost), []);
    } finally {
      if (fs.lstatSync(hosts, { throwIfNoEntry: false })?.isSymbolicLink())
        fs.unlinkSync(hosts);
      fs.renameSync(parked, hosts);
    }

    // 4. POSIX permissions the current user lacks refuse the fallback.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const records = path.join(usable, PROJECT_RECORD_DIRECTORY);
      fs.mkdirSync(records, { recursive: true, mode: 0o700 });
      try {
        const posixLedger = new TestFailureLedger();
        for (const [mode, missing] of [
          [0o600, fs.constants.X_OK],
          [0o300, fs.constants.R_OK],
        ] as const) {
          posixLedger.row(`mode 0o${mode.toString(8)}`, () => {
            fs.chmodSync(records, mode);
            fs.accessSync(records, fs.constants.W_OK);
            assert.throws(() => fs.accessSync(records, missing));
            off(withFallback);
            assert.throws(
              () => prepareProjectRecordDirectory(records, true),
              /unsafe private project record directory/,
            );
          });
        }
        posixLedger.throwIfFailed(
          "POSIX fallback permission refusal rows failed",
        );
      } finally {
        fs.chmodSync(records, 0o700);
      }
    }
  } finally {
    process.off("warning", listen);
  }
}
