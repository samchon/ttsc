import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TtscProjectRouting } from "../../../../../packages/unplugin/src/core/transform/tsconfig/TtscProjectRouting";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies per-pass routing memoization and Turbopack worker identity reuse.
 *
 * 1. `TtscProjectRouting.aliasPaths` and `TtscProjectRouting.cacheKey` reuse
 *    translated aliases and cache keys across sibling files in one pass, with
 *    zero extra filesystem realpath probes on repeat lookups and fresh answers
 *    when aliases or compiler options change.
 * 2. `createTurbopackWatchState.prepare` resolves physical path identities once
 *    per unique lexical `(projectRoot, toolDirectory)` pair and performs zero
 *    additional realpath/stat probes on subsequent deliveries for the same
 *    root.
 * 3. `readProjectRecordFile` rejects malformed input maps early without accepting
 *    non-record entries.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `TtscProjectRouting.create`, `createTurbopackWatchState`, and `readProjectRecordFile` with counting filesystem doubles.
 * @evidence contracts/testing.md#independent-expectations Verifies exact reference identity on alias reuse, zero filesystem probes on repeat lookups, and `undefined` for malformed record maps.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts first versus repeated lookups for identical inputs, changed alias/option references, and valid versus malformed record entries.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler, watcher, or bundler host.
 */
export function test_routing_and_turbopack_reuse_bounded_work(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "TtscProjectRouting memoizes aliasPaths and cacheKey per pass",
    () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 2;\n",
      });
      const tsconfig = path.join(root, "tsconfig.json");
      let realpaths = 0;
      const routing = TtscProjectRouting.create({
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        realpath: (location) => {
          realpaths += 1;
          return fs.realpathSync.native(location);
        },
      });
      const aliases = { "@": path.join(root, "src") };
      const firstAliases = routing.aliasPaths(aliases);
      const secondAliases = routing.aliasPaths(aliases);
      assert.strictEqual(
        secondAliases,
        firstAliases,
        "identical alias reference in one pass must reuse translated paths",
      );
      const otherAliases = routing.aliasPaths({
        "@other": path.join(root, "src"),
      });
      assert.notStrictEqual(otherAliases, firstAliases);

      const options = resolveOptions({});
      const env = { ...process.env };
      const firstKey = routing.cacheKey({
        aliasPaths: firstAliases,
        compilerEnvironment: env,
        compilerOptions: options.compilerOptions,
        plugins: options.plugins,
        projectRoot: root,
        tsconfig,
      });
      const afterFirst = realpaths;
      assert.ok(
        afterFirst > 0,
        "first cacheKey call must resolve path identities",
      );
      const secondKey = routing.cacheKey({
        aliasPaths: firstAliases,
        compilerEnvironment: env,
        compilerOptions: options.compilerOptions,
        plugins: options.plugins,
        projectRoot: root,
        tsconfig,
      });
      assert.equal(secondKey, firstKey);
      assert.equal(
        realpaths,
        afterFirst,
        "repeat cacheKey call in the same pass must perform zero extra realpath probes",
      );
      const changedKey = routing.cacheKey({
        aliasPaths: otherAliases,
        compilerEnvironment: env,
        compilerOptions: options.compilerOptions,
        plugins: options.plugins,
        projectRoot: root,
        tsconfig,
      });
      assert.notEqual(changedKey, firstKey);
    },
  );

  ledger.row(
    "createTurbopackWatchState detects symlink retargets while keeping caseSensitive probes bounded",
    () => {
      const parent = TestProject.tmpdir("ttsc-turbopack-retarget-");
      const rootA = path.join(parent, "root-a");
      const rootB = path.join(parent, "root-b");
      const link = path.join(parent, "active");
      fs.mkdirSync(path.join(rootA, "src"), { recursive: true });
      fs.mkdirSync(path.join(rootB, "src"), { recursive: true });
      fs.symlinkSync(
        rootA,
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
      const toolDirectory = path.join(link, "node_modules", ".cache", "ttsc");
      let caseChecks = 0;
      let opened = 0;
      let refreshed = 0;
      let begins = 0;
      const stubBridge: HostWatchBridge = {
        begin: () => ++begins,
        changed: () => undefined,
        close: async () => undefined,
        compiled: () => undefined,
        owes: () => false,
        register: () => undefined,
      };
      const watchState = createTurbopackWatchState({
        filesystem: {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          caseSensitive: (directory) => {
            caseChecks += 1;
            return DEFAULT_FILESYSTEM_OPERATIONS.caseSensitive?.(directory);
          },
        },
        openBridge: () => {
          opened += 1;
          return stubBridge;
        },
        refreshRecords: () => {
          refreshed += 1;
        },
      });
      watchState.prepare({
        projectRoot: link,
        toolDirectory,
        compilerArguments: "args-v1",
        watching: true,
        canWatch: true,
      });
      const checksAfterFirst = caseChecks;
      assert.equal(opened, 1);
      assert.equal(refreshed, 1);
      for (let i = 0; i < 10; i++) {
        watchState.prepare({
          projectRoot: link,
          toolDirectory,
          compilerArguments: "args-v1",
          watching: true,
          canWatch: true,
        });
      }
      assert.equal(
        caseChecks,
        checksAfterFirst,
        "repeated prepare() calls for an unchanged physical root must perform zero extra caseSensitive probes",
      );
      assert.equal(opened, 1);
      assert.equal(refreshed, 1);
      assert.equal(begins, 11);

      fs.rmSync(link, { recursive: true, force: true });
      fs.symlinkSync(
        rootB,
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
      watchState.prepare({
        projectRoot: link,
        toolDirectory,
        compilerArguments: "args-v1",
        watching: true,
        canWatch: true,
      });
      assert.equal(
        opened,
        2,
        "retargeting a symlinked projectRoot must open a bridge for the new physical root",
      );
      assert.equal(
        refreshed,
        2,
        "retargeting a symlinked projectRoot must refresh records for the new physical tool directory",
      );
    },
  );

  ledger.row(
    "readProjectRecordFile rejects malformed input maps cleanly",
    () => {
      const root = TestProject.tmpdir("ttsc-record-early-refusal-");
      const file = path.join(root, "record.json");
      fs.writeFileSync(
        file,
        JSON.stringify({
          tsconfig: path.join(root, "tsconfig.json"),
          root,
          signal: 1,
          membership: null,
          inputs: {
            bad: "not-an-evidence-object",
            valid: { identity: "id", missing: false },
          },
        }),
      );
      assert.equal(readProjectRecordFile(file), undefined);
    },
  );

  ledger.throwIfFailed("routing and turbopack bounded work checks");
}
