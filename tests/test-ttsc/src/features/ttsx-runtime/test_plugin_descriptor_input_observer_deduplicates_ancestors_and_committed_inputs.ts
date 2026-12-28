import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginDescriptorInputObserver } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObserver";

/**
 * Verifies `PluginDescriptorInputObserver` reads an absent path no further than
 * its metadata, reports each symlink ancestor once, brackets the read of an
 * existing file, and keeps nothing between two observations.
 *
 * A descriptor evaluation observes project configs outside module resolution.
 * Reading a missing one with `statSync` and `realpathSync.native`, or a present
 * one more than once, was paid in every isolated evaluator.
 *
 * 1. Observe a missing path under a symlink ancestor; assert `lstatSync` runs once
 *    for it, `statSync` and `realpathSync.native` run only for the link, and
 *    both records carry a signature.
 * 2. Observe an existing regular file; assert it is read once and `statSync` is
 *    not repeated for a non-symlink file, then mutate it during the read and
 *    expect `unstable: true`, as for a file its caller knows to have moved.
 * 3. Create the missing file and retarget the symlink; assert the next observation
 *    reports both afresh.
 * 4. Refuse the read, the physical path and then every inspection; assert that
 *    each unread fact is null and that only the last leaves no proof.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises PluginDescriptorInputObserver with a counting filesystem operations adapter over a real temporary tree with a directory symlink, verifying exact syscall counts, emitted NDJSON records, instability detection and fresh re-observation.
 * @evidence contracts/testing.md#independent-expectations Authored tree depth and literal file contents fix exact upper bounds on lstatSync, statSync and realpathSync.native calls and expected record fields independently of implementation internals.
 * @evidence contracts/testing.md#distinguishing-cases A missing path below a symlink ancestor, an existing regular file, a mid-read mutation, a declared movement, three refused operations, and a second observation after file creation and symlink retargeting cover each validity boundary.
 * @evidence contracts/testing.md#execution-ownership Discovered unit calls PluginDescriptorInputObserver directly with injected counting filesystem operations over an owned temporary directory removed in finally; no fs global is replaced and no child process or host runs.
 */
export function test_plugin_descriptor_input_observer_deduplicates_ancestors_and_committed_inputs(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-descriptor-observer-")),
  );
  const failures: unknown[] = [];
  const verify = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  try {
    const realTarget = path.join(root, "store", "pkg");
    const altTarget = path.join(root, "store", "pkg-v2");
    fs.mkdirSync(path.join(realTarget, "a", "b"), { recursive: true });
    fs.mkdirSync(path.join(altTarget, "a", "b"), { recursive: true });
    const linkDir = path.join(root, "linked-pkg");
    const link = (target: string): void =>
      fs.symlinkSync(
        target,
        linkDir,
        process.platform === "win32" ? "junction" : "dir",
      );
    link(realTarget);
    const existingFile = path.join(linkDir, "a", "b", "present.js");
    const missingFile = path.join(linkDir, "a", "b", "missing-mod", "cand.js");
    fs.writeFileSync(existingFile, "module.exports = 1;\n");

    const calls = {
      lstat: [] as string[],
      stat: [] as string[],
      realpath: [] as string[],
      readFile: [] as string[],
    };
    let mutateOnNextRead: (() => void) | undefined;
    const operations: PluginDescriptorInputObserver.FilesystemOperations = {
      lstatSync: ((target: fs.PathLike, options?: unknown) => {
        calls.lstat.push(String(target));
        return fs.lstatSync(
          target,
          options as Parameters<typeof fs.lstatSync>[1],
        );
      }) as typeof fs.lstatSync,
      statSync: ((target: fs.PathLike, options?: unknown) => {
        calls.stat.push(String(target));
        return fs.statSync(
          target,
          options as Parameters<typeof fs.statSync>[1],
        );
      }) as typeof fs.statSync,
      realpathSyncNative: (file: string) => {
        calls.realpath.push(file);
        return fs.realpathSync.native(file);
      },
      readFileSync: (file: string) => {
        calls.readFile.push(file);
        const bytes = fs.readFileSync(file);
        mutateOnNextRead?.();
        mutateOnNextRead = undefined;
        return bytes;
      },
    };
    const observe = (
      input: Parameters<typeof PluginDescriptorInputObserver.observe>[0],
      refused: Partial<PluginDescriptorInputObserver.FilesystemOperations> = {},
    ): PluginDescriptorInputObserver.InputRecord[] => {
      for (const list of Object.values(calls)) list.length = 0;
      return PluginDescriptorInputObserver.observe(input, {
        ...operations,
        ...refused,
      }).map(
        (line) => JSON.parse(line) as PluginDescriptorInputObserver.InputRecord,
      );
    };

    verify("a missing path costs its own metadata and that of its link", () => {
      const records = observe({ resolved: missingFile });
      assert.deepEqual(
        records.map((record) => record.resolved),
        [missingFile, linkDir],
      );
      assert.equal(records[0]!.hash, null);
      assert.equal(records[0]!.realpath, null);
      assert.equal(records[1]!.realpath, realTarget);
      for (const record of records) {
        assert.equal(record.unstable, undefined);
        assert.equal(typeof record.signature, "string");
      }
      assert.equal(
        calls.lstat.filter((file) => file === missingFile).length,
        1,
      );
      assert.deepEqual(calls.realpath, [linkDir]);
      assert.deepEqual(new Set(calls.stat), new Set([linkDir]));
      assert.deepEqual(calls.readFile, []);
    });

    verify("an existing file is read once between two readings", () => {
      const [stable] = observe({ resolved: existingFile });
      assert.equal(stable!.unstable, undefined);
      assert.equal(stable!.realpath, fs.realpathSync.native(existingFile));
      assert.deepEqual(calls.readFile, [existingFile]);
      assert.equal(calls.stat.includes(existingFile), false);

      const [moved] = observe({ resolved: existingFile, unstable: true });
      assert.equal(moved!.unstable, true);
      assert.equal(moved!.signature, undefined);
      assert.equal(moved!.hash, stable!.hash);

      mutateOnNextRead = () =>
        fs.writeFileSync(existingFile, "module.exports = 222;\n");
      const [racing] = observe({ resolved: existingFile });
      assert.equal(
        racing!.unstable,
        true,
        "a file modified between the two readings must be marked unstable",
      );
    });

    verify("the next observation reads the filesystem afresh", () => {
      fs.rmSync(linkDir, { force: true });
      link(altTarget);
      fs.mkdirSync(path.dirname(missingFile), { recursive: true });
      fs.writeFileSync(missingFile, "module.exports = 99;\n");
      const [created, retargeted] = observe({ resolved: missingFile });
      assert.equal(typeof created!.hash, "string");
      assert.equal(created!.realpath, fs.realpathSync.native(missingFile));
      assert.equal(retargeted!.resolved, linkDir);
      assert.equal(retargeted!.realpath, altTarget);
    });

    verify("a refused operation leaves its own fact unread", () => {
      const plain = path.join(altTarget, "plain.js");
      fs.writeFileSync(plain, "");
      const refuse = (): never => {
        throw Object.assign(new Error("refused"), { code: "EACCES" });
      };
      const [unread] = observe({ resolved: plain }, { readFileSync: refuse });
      assert.equal(unread!.hash, null);
      assert.equal(unread!.realpath, plain);
      assert.equal(typeof unread!.signature, "string");
      const [unplaced] = observe(
        { resolved: plain },
        { realpathSyncNative: refuse },
      );
      assert.equal(typeof unplaced!.hash, "string");
      assert.equal(unplaced!.realpath, null);
      assert.equal(typeof unplaced!.signature, "string");
      for (const code of ["EACCES", "ENOENT"]) {
        const records = observe(
          { resolved: plain },
          {
            lstatSync: (() => {
              throw Object.assign(new Error("refused"), { code });
            }) as unknown as typeof fs.lstatSync,
          },
        );
        assert.equal(records.length, 1, code);
        assert.equal(records[0]!.hash, null, code);
        assert.equal(records[0]!.unstable, true, code);
      }
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "PluginDescriptorInputObserver observation matrix failed",
    );
}
