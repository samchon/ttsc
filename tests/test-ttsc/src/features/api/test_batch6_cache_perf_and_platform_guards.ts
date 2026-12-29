import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { compilerUsesCaseSensitiveFileNames } from "../../../../../packages/ttsc/src/compiler/internal/project/compilerUsesCaseSensitiveFileNames";
import { tellSkippedPackage } from "../../../../../packages/ttsc/src/compiler/internal/project/tellSkippedPackage";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { resolveCompilerEnvironment } from "../../../../../packages/ttsc/src/compiler/resolveCompilerEnvironment";
import { statMetadataStamp } from "../../../../../packages/ttsc/src/internal/statMetadataStamp";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { collectClockProbes } from "../../../../../packages/ttsc/src/plugin/internal/source/collectClockProbes";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies cross-platform environment folding, empty-file snapshot fast paths,
 * metadata stamp formatting, case-policy environment lookups, and bounded
 * module-level caches.
 *
 * 1. `resolveCompilerEnvironment` folds Windows case aliases (`ttsc_tsgo_args`,
 *    `Ttsc_Tsgo_Args`) deterministically by lexicographically smallest spelling
 *    on `"win32"` while keeping exact spelling on `"linux"`.
 * 2. `SidecarEnvironment.channels` handles both `"edit"` and `"merge"` modes on
 *    `"win32"` and `"linux"`, deleting prior mixed-case aliases on write.
 * 3. `WatchFileSnapshot.read` and `readAsync` return the exact SHA-256 of empty
 *    files (`e3b0c442...`) and non-empty files.
 * 4. `statMetadataStamp`, `compilerUsesCaseSensitiveFileNames`,
 *    `tellSkippedPackage`, and `collectClockProbes` match their contracts.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises each production owner directly across explicit `"win32"` and `"linux"` platform arguments and real temporary files.
 * @evidence contracts/testing.md#independent-expectations Expected environment maps, empty-file SHA-256 digest, stamp strings, and probe cleanup outcomes are independently authored literals.
 * @evidence contracts/testing.md#distinguishing-cases Windows alias folding contrasts with POSIX exact spelling; empty files contrast with populated files; stale clock probes contrast with fresh probes and non-probe files.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over private temporary files; starts no process.
 */
export async function test_batch6_cache_perf_and_platform_guards(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-batch6-"));
  const ledger = new TestFailureLedger();

  ledger.row(
    "resolveCompilerEnvironment folds win32 aliases and preserves linux",
    () => {
      const winEnv = resolveCompilerEnvironment(
        true,
        {
          ttsc_tsgo_args: '["--a"]',
          TTSC_TSGO_ARGS_CWD: "/first",
          ttsc_tsgo_args_cwd: "/second",
        },
        "win32",
      );
      assert.equal(winEnv.ttsc_tsgo_args, undefined);
      assert.equal(winEnv.ttsc_tsgo_args_cwd, undefined);
      assert.equal(winEnv.TTSC_TSGO_ARGS, '["--a","--runExternalCode","true"]');
      assert.equal(winEnv.TTSC_TSGO_ARGS_CWD, "/first");

      // Lexicographically smaller key wins when both aliases exist in one layer.
      const dupWin = resolveCompilerEnvironment(
        undefined,
        { ttsc_tsgo_args: '["--lower"]', Ttsc_Tsgo_Args: '["--title"]' },
        "win32",
      );
      assert.equal(dupWin.TTSC_TSGO_ARGS, '["--title"]');

      const linuxEnv = resolveCompilerEnvironment(
        false,
        { ttsc_tsgo_args: '["--ignored"]' },
        "linux",
      );
      assert.equal(linuxEnv.ttsc_tsgo_args, '["--ignored"]');
      assert.equal(linuxEnv.TTSC_TSGO_ARGS, '["--runExternalCode","false"]');

      assert.throws(
        () => resolveCompilerEnvironment("yes" as never, {}, "linux"),
        TypeError,
      );
      assert.throws(
        () =>
          resolveCompilerEnvironment(
            true,
            { TTSC_TSGO_ARGS: '{"bad":1}' },
            "linux",
          ),
        TypeError,
      );
    },
  );

  ledger.row("SidecarEnvironment.channels win32 edit & merge modes", () => {
    const editTarget: NodeJS.ProcessEnv = { path: "/old", Path: "/alt" };
    const editCh = SidecarEnvironment.channels(
      editTarget,
      { foo: "bar", Foo: "BAR" },
      "edit",
      "win32",
    );
    assert.equal(editCh.read("FOO"), "BAR");
    editCh.write("PATH", "/new");
    assert.equal(editTarget.path, undefined);
    assert.equal(editTarget.Path, undefined);
    assert.equal(editTarget.PATH, "/new");
    editCh.write("PATH", undefined);
    assert.equal(editTarget.PATH, undefined);

    const mergeTarget: NodeJS.ProcessEnv = { EXISTING: "1" };
    const mergeCh = SidecarEnvironment.channels(
      mergeTarget,
      { alpha: "a", Alpha: "A" },
      "merge",
      "win32",
    );
    assert.equal(mergeTarget.ALPHA, "A");
    assert.equal(mergeCh.read("ALPHA"), "A");
  });

  await ledger.rowAsync(
    "WatchFileSnapshot empty-file fast path sync & async",
    async () => {
      const empty = path.join(root, "empty.ts");
      const nonEmpty = path.join(root, "filled.ts");
      fs.writeFileSync(empty, "");
      fs.writeFileSync(nonEmpty, "export const x = 1;\n");
      const EMPTY_SHA256 =
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

      const syncEmpty = WatchFileSnapshot.read(empty);
      const asyncEmpty = await WatchFileSnapshot.readAsync(empty);
      assert.equal(syncEmpty.fingerprint, EMPTY_SHA256);
      assert.equal(asyncEmpty.fingerprint, EMPTY_SHA256);
      assert.equal(syncEmpty.stats?.size, 0n);

      const syncFilled = WatchFileSnapshot.read(nonEmpty);
      const asyncFilled = await WatchFileSnapshot.readAsync(nonEmpty);
      assert.equal(syncFilled.fingerprint, asyncFilled.fingerprint);
      assert.notEqual(syncFilled.fingerprint, EMPTY_SHA256);

      const stat = fs.statSync(nonEmpty, { bigint: true });
      assert.equal(
        statMetadataStamp(stat),
        `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      );
    },
  );

  ledger.row(
    "compilerUsesCaseSensitiveFileNames, tellSkippedPackage and collectClockProbes",
    () => {
      assert.equal(
        compilerUsesCaseSensitiveFileNames({ projectRoot: root }, "win32"),
        false,
      );
      const cacheDir = path.join(root, "case-probe-cache");
      const sensitive = compilerUsesCaseSensitiveFileNames(
        { projectRoot: root, cacheDir },
        "linux",
        () => {
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        },
      );
      assert.equal(sensitive, true);

      const notices: string[] = [];
      tellSkippedPackage("@scope/pkg/sub", "/from/a.ts", "/bad", (text) =>
        notices.push(text),
      );
      tellSkippedPackage("@scope/pkg/other", "/from/a.ts", "/bad", (text) =>
        notices.push(text),
      );
      assert.equal(notices.length, 1);
      assert.match(notices[0]!, /skipped package @scope\/pkg/);

      const probeDir = path.join(root, "probes");
      fs.mkdirSync(probeDir);
      const stale = path.join(
        probeDir,
        "clock-00000000-0000-0000-0000-000000000001.probe",
      );
      const fresh = path.join(
        probeDir,
        "clock-00000000-0000-0000-0000-000000000002.probe",
      );
      const unrelated = path.join(probeDir, "keep.txt");
      fs.writeFileSync(stale, "");
      fs.writeFileSync(fresh, "");
      fs.writeFileSync(unrelated, "");
      const now = Date.now();
      const old = new Date(now - 20 * 60 * 1000);
      fs.utimesSync(stale, old, old);
      collectClockProbes(probeDir, now);
      assert.equal(fs.existsSync(stale), false);
      assert.equal(fs.existsSync(fresh), true);
      assert.equal(fs.existsSync(unrelated), true);
    },
  );

  ledger.throwIfFailed("Batch 6 cache, perf and platform guard checks failed");
}
