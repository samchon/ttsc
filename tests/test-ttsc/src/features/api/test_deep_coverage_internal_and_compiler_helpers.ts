import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CompilerArgumentsInspection } from "../../../../../packages/ttsc/src/compiler/internal/CompilerArgumentsInspection";
import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { bufferResidentCheckEntryRequests } from "../../../../../packages/ttsc/src/compiler/internal/build/bufferResidentCheckEntryRequests";
import { projectInputSnapshotsEqual } from "../../../../../packages/ttsc/src/compiler/internal/build/projectInputSnapshotsEqual";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { observeLexicalPackagePath } from "../../../../../packages/ttsc/src/compiler/internal/project/observeLexicalPackagePath";
import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { E2ETraceCore } from "../../../../../packages/ttsc/src/internal/E2ETraceCore";
import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { TrustedNodeOptions } from "../../../../../packages/ttsc/src/internal/TrustedNodeOptions";
import { TrustedPreloadGraph } from "../../../../../packages/ttsc/src/internal/TrustedPreloadGraph";
import { observeConfigCandidate } from "../../../../../packages/ttsc/src/internal/observeConfigCandidate";
import type { ProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/ProjectInputPathIdentityContext";
import { CompilerOutputLayout } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerOutputLayout";
import { ProjectInputGlob } from "../../../../../packages/ttsc/src/launcher/internal/watch/ProjectInputGlob";

function createSyntheticIdentities(
  sensitive: boolean | undefined,
): ProjectInputPathIdentityContext {
  const normalize = (file: string): string => {
    const resolved = path.resolve(file);
    return sensitive === false ? resolved.toLowerCase() : resolved;
  };
  const within = (root: string, candidate: string): boolean => {
    const rel = path.relative(normalize(root), normalize(candidate));
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  return {
    platform: process.platform,
    resolve(file: string) {
      const resolved = path.resolve(file);
      return { path: resolved, key: normalize(resolved) };
    },
    caseSensitive() {
      return sensitive;
    },
    isWithin: within,
    lexicalIsWithin: within,
    lexicalKey: normalize,
    lexicalMatches(left: string, right: string) {
      return normalize(left) === normalize(right);
    },
  };
}

/**
 * Exercise edge-case decision branches across pure internal, compiler-project,
 * watch-glob, output-layout, trace-core, trash-drain, preload-graph, and
 * resident-check-buffer helpers without spawning real child processes.
 *
 * @evidence contracts/testing.md#behavioral-verification Verifies glob prefix pruning, case-insensitive output reference counting, snapshot inequality, trace error/short-write handling, trash draining stops, preload graph validation, config-candidate TOCTOU/read failures, resident request buffer overflow, project guard inspection, lexical worker fault retirement, and owning-config cache invalidation through public internal contracts.
 * @evidence contracts/testing.md#independent-expectations Expected booleans, map keys, error messages, and invalidation payloads are computed directly from the synthetic inputs without calling the code under test to build expectations.
 * @evidence contracts/testing.md#distinguishing-cases Includes both matching and mismatching prefixes, single vs multi-spelling shared outputs, under-limit vs over-limit buffered requests, valid vs failing worker transports, and readable vs missing/invalid config caches.
 * @evidence contracts/testing.md#execution-ownership Every temporary directory is created inside `os.tmpdir()` and removed in `finally`, and worker/IO seams are injected in-process without mutating global state or spawning processes.
 */
export async function test_deep_coverage_internal_and_compiler_helpers(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-deep-cov-a-"));
  try {
    // 1. ProjectInputGlob: prefix matching, case-insensitive descent, mismatches
    {
      const ciIds = createSyntheticIdentities(false);
      const csIds = createSyntheticIdentities(true);
      const pattern = path.join(root, "src", "sub", "*.ts");
      const compiledCi = ProjectInputGlob.compile(pattern, ciIds);
      const compiledCs = ProjectInputGlob.compile(pattern, csIds);

      // dirParts.length <= prefix.length with empty & matching/mismatching prefix
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(
          compiledCi,
          ["src", "sub"],
          ["src", "sub"],
          false,
          [],
        ),
        true,
      );
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(
          compiledCi,
          ["src", "sub"],
          ["src", "sub"],
          false,
          ["SRC"],
        ),
        true,
      );
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(
          compiledCi,
          ["src", "sub"],
          ["src", "sub"],
          false,
          ["other"],
        ),
        false,
      );
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(
          compiledCs,
          ["src", "sub"],
          undefined,
          true,
          ["SRC"],
        ),
        false,
      );
      // dirParts.length > prefix.length with prefix mismatch
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(compiledCs, ["src"], undefined, true, [
          "other",
          "sub",
        ]),
        false,
      );
      // compiled.caseInsensitive branch in mayMatchBelow
      const nestedCi = ProjectInputGlob.compile(
        path.join(root, "pkg", "d*", "Dir", "*.ts"),
        ciIds,
      );
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(nestedCi, ["pkg"], ["pkg"], false, [
          "PKG",
          "D1",
          "dir",
        ]),
        true,
      );
      assert.strictEqual(
        ProjectInputGlob.mayMatchBelow(nestedCi, ["pkg"], ["pkg"], false, [
          "PKG",
          "D1",
          "nope",
        ]),
        false,
      );
      // matchesRelative with prefix mismatch & length <= prefix
      assert.strictEqual(
        ProjectInputGlob.matchesRelative(nestedCi, ["pkg"], undefined, true, [
          "pkg",
        ]),
        false,
      );
      assert.strictEqual(
        ProjectInputGlob.matchesRelative(nestedCi, ["pkg"], undefined, true, [
          "other",
          "d1",
          "Dir",
          "a.ts",
        ]),
        false,
      );
      assert.strictEqual(
        ProjectInputGlob.matchesRelative(nestedCi, ["pkg"], ["pkg"], false, [
          "PKG",
          "D1",
          "dir",
          "a.ts",
        ]),
        true,
      );
    }

    // 2. CompilerOutputLayout: shared-output active spelling removal & non-emittable extension
    {
      const ciIds = createSyntheticIdentities(false);
      const products: CompilerOutputLayout.CompilerOutputFiles = {
        files: new Map(),
        shared: new Map(),
      };
      const upper = path.join(root, "Dist", "Index.js");
      const lower = path.join(root, "dist", "index.js");
      CompilerOutputLayout.updateCompilerOutput(products, upper, ciIds, 1);
      CompilerOutputLayout.updateCompilerOutput(products, lower, ciIds, 1);
      const key = ciIds.resolve(lower).key;
      assert.strictEqual(products.files.get(key), lower);
      assert.strictEqual(products.shared.has(key), true);
      // Removing the active spelling switches products.files to the surviving spelling.
      CompilerOutputLayout.updateCompilerOutput(products, lower, ciIds, -1);
      assert.strictEqual(products.files.get(key), upper);
      assert.strictEqual(products.shared.has(key), false);

      const visited: string[] = [];
      CompilerOutputLayout.visitCompilerOutputs(
        { root } as Parameters<
          typeof CompilerOutputLayout.visitCompilerOutputs
        >[0],
        {
          declaration: false,
          declarationMap: false,
          incremental: false,
          javascript: true,
          outDir: path.join(root, "out"),
          rootDir: root,
          sourceMap: false,
        },
        [path.join(root, "notes.txt"), path.join(root, "app.ts")],
        ciIds,
        (file) => visited.push(file),
      );
      assert.deepStrictEqual(visited, [path.join(root, "out", "app.js")]);
    }

    // 3. projectInputSnapshotsEqual: declared mismatch & reloadDirectoryEntries key differences
    {
      const base = {
        root,
        files: ["a.ts"],
        globs: [],
        reloadDirectories: [],
        reloadFiles: [],
        reloadDirectoryEntries: { [root]: ["tsconfig.json"] },
      };
      assert.strictEqual(
        projectInputSnapshotsEqual(
          {
            ...base,
            declared: {
              files: ["a.ts"],
              globs: [],
              reloadDirectories: [],
              reloadFiles: [],
            },
          },
          base,
          true,
        ),
        false,
      );
      assert.strictEqual(
        projectInputSnapshotsEqual(
          base,
          {
            ...base,
            reloadDirectoryEntries: {
              [root]: ["tsconfig.json"],
              [path.join(root, "sub")]: ["tsconfig.json"],
            },
          },
          false,
        ),
        false,
      );
      assert.strictEqual(
        projectInputSnapshotsEqual(
          base,
          {
            ...base,
            reloadDirectoryEntries: {
              [path.join(root, "other")]: ["tsconfig.json"],
            },
          },
          false,
        ),
        false,
      );
    }

    // 4. E2ETraceCore: non-Error serializeError & zero-progress writeCompleteBuffer
    {
      assert.deepStrictEqual(E2ETraceCore.serializeError("plain failure"), {
        message: "plain failure",
      });
      assert.throws(
        () => E2ETraceCore.writeCompleteBuffer(0, Buffer.from("abc"), () => 0),
        /trace short write/,
      );
    }

    // 5. RuntimeTrash.drain: canChange refusal, non-directory entry, stop limit
    {
      const trashParent = path.join(root, "trash-case");
      const trashDir = path.join(trashParent, RuntimeTrash.DIRNAME);
      fs.mkdirSync(path.join(trashDir, "0001-dir", "nested"), {
        recursive: true,
      });
      fs.writeFileSync(path.join(trashDir, "0001-dir", "nested", "a.txt"), "a");
      fs.writeFileSync(path.join(trashDir, "0002-file"), "stray");
      fs.mkdirSync(path.join(trashDir, "0003-keep"), { recursive: true });
      fs.writeFileSync(path.join(trashDir, "0003-keep", "b.txt"), "b");

      // Deny changes inside nested directory so removeDirectory stops early.
      const blockedDir = path.join(trashDir, "0001-dir", "nested");
      const stop1 = RuntimeTrash.drain(
        trashParent,
        (dir) => dir !== blockedDir,
      );
      await stop1(0);
      assert.strictEqual(fs.existsSync(path.join(blockedDir, "a.txt")), true);
      assert.strictEqual(
        fs.existsSync(path.join(trashDir, "0002-file")),
        false,
      );

      // Re-drain with full permission and stop(0) to exercise deletedSinceStop.
      const stop2 = RuntimeTrash.drain(trashParent);
      await stop2(0);
      assert.deepStrictEqual(fs.readdirSync(trashDir), []);

      // Deny changes on trashDir itself.
      fs.mkdirSync(path.join(trashDir, "0004-denied"), { recursive: true });
      const stop3 = RuntimeTrash.drain(trashParent, () => false);
      await stop3();
      assert.strictEqual(
        fs.existsSync(path.join(trashDir, "0004-denied")),
        true,
      );
    }

    // 6. TrustedPreloadGraph & TrustedNodeOptions: builtin skipping, nodePathDiffers, identities fn, unreadable digest
    {
      const preloadFile = path.join(root, "preload.cjs");
      fs.writeFileSync(preloadFile, "module.exports = 1;\n");
      const physicalPreload = fs.realpathSync.native(preloadFile);
      const builtinChild = {
        id: "node:fs",
        filename: "node:fs",
        children: [],
      } as unknown as NodeJS.Module;
      const rootMod = {
        id: physicalPreload,
        filename: physicalPreload,
        children: [builtinChild],
      } as unknown as NodeJS.Module;

      const walked = TrustedPreloadGraph.walkModuleGraph([physicalPreload], {
        [physicalPreload]: rootMod,
      });
      assert.deepStrictEqual(walked, [physicalPreload]);

      // Bare specifier refused when nodePathDiffers is true.
      assert.strictEqual(
        TrustedPreloadGraph.resolveTrustedRoots({
          cwd: root,
          rawOptions: "-r some-bare-pkg",
          rawTrusted: physicalPreload,
          nodePathDiffers: true,
        }),
        null,
      );

      // TrustedNodeOptions.key with function identities callback + throwing identities store
      let identitiesCalled = 0;
      const keyResult = TrustedNodeOptions.key({
        cwd: root,
        env: {
          ...process.env,
          NODE_OPTIONS: `-r ${JSON.stringify(preloadFile)}`,
          TTSC_CACHE_TRUSTED_PRELOADS: physicalPreload,
        },
        cache: { [physicalPreload]: rootMod },
        identities: () => {
          identitiesCalled++;
          return undefined;
        },
      });
      assert.strictEqual(identitiesCalled, 1);
      assert.strictEqual(typeof keyResult, "string");

      // Throwing during preload digest returns null.
      const badStore = {
        read() {
          throw new Error("boom");
        },
      } as unknown as Parameters<
        typeof TrustedNodeOptions.key
      >[0]["identities"];
      const failedKey = TrustedNodeOptions.key({
        cwd: root,
        env: {
          ...process.env,
          NODE_OPTIONS: `-r ${JSON.stringify(preloadFile)}`,
          TTSC_CACHE_TRUSTED_PRELOADS: physicalPreload,
        },
        cache: { [physicalPreload]: rootMod },
        identities: badStore,
      });
      assert.strictEqual(failedKey, null);
    }

    // 7. observeConfigCandidate: reader returning undefined, reader throwing, realpath missing/error
    {
      const cfgFile = path.join(root, "candidate.json");
      fs.writeFileSync(cfgFile, "{}");
      assert.deepStrictEqual(
        observeConfigCandidate(
          cfgFile,
          () => undefined as unknown as Uint8Array,
        ),
        { kind: "file", realpath: fs.realpathSync.native(cfgFile) },
      );
      assert.deepStrictEqual(
        observeConfigCandidate(cfgFile, () => {
          throw new Error("read fail");
        }),
        { kind: "file", realpath: fs.realpathSync.native(cfgFile) },
      );
      assert.deepStrictEqual(
        observeConfigCandidate(cfgFile, undefined, () => {
          const err = new Error("missing") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        }),
        { kind: "absent", hash: null, realpath: null },
      );
      const permErr = new Error("denied") as NodeJS.ErrnoException;
      permErr.code = "EACCES";
      assert.deepStrictEqual(
        observeConfigCandidate(cfgFile, undefined, () => {
          throw permErr;
        }),
        { kind: "unreadable", error: permErr, realpath: null },
      );
    }

    // 8. CompilerArgumentsInspection: non-regular file & mutation during observation
    {
      assert.throws(
        () => CompilerArgumentsInspection.observeInputFile(root),
        /not a regular file/,
      );
      const target = path.join(root, "resp.txt");
      fs.writeFileSync(target, "before");
      assert.throws(
        () =>
          CompilerArgumentsInspection.observeInputFile(
            target,
            "source",
            (f) => {
              fs.writeFileSync(f, "after-longer-content");
              return "fake";
            },
          ),
        /changed during observation/,
      );
    }

    // 9. CompilerRootNames.sourceRoot: empty configs, unreadable config, literal files
    {
      assert.strictEqual(
        CompilerRootNames.sourceRoot([], () => ({})),
        undefined,
      );
      const missingCfg = path.join(root, "missing-tsconfig.json");
      assert.strictEqual(
        CompilerRootNames.sourceRoot([missingCfg], () => {
          throw new Error("unreadable");
        }),
        undefined,
      );
      const literalProject = path.join(root, "literal-proj");
      fs.mkdirSync(path.join(literalProject, "a"), { recursive: true });
      fs.mkdirSync(path.join(literalProject, "b"), { recursive: true });
      fs.writeFileSync(
        path.join(literalProject, "a", "one.ts"),
        "export const a = 1;\n",
      );
      fs.writeFileSync(
        path.join(literalProject, "b", "two.ts"),
        "export const b = 2;\n",
      );
      const literalCfg = path.join(literalProject, "tsconfig.json");
      fs.writeFileSync(
        literalCfg,
        JSON.stringify({ files: ["a/one.ts", "b/two.ts"] }),
      );
      const computedRoot = CompilerRootNames.sourceRoot([literalCfg], (file) =>
        JSON.parse(fs.readFileSync(file, "utf8")),
      );
      assert.strictEqual(computedRoot, literalProject);
    }

    // 10. bufferResidentCheckEntryRequests: changed overflow & external overflow past LIMIT (1024)
    {
      const checks = [{ entryIndex: 0, key: "k0" }];
      const pending = new Map();
      const firstChanged = Array.from({ length: 600 }, (_, i) => `a/${i}.ts`);
      const secondChanged = Array.from({ length: 600 }, (_, i) => `b/${i}.ts`);
      bufferResidentCheckEntryRequests(pending, checks, {
        changed: firstChanged,
        complete: true,
      });
      bufferResidentCheckEntryRequests(pending, checks, {
        changed: secondChanged,
        complete: true,
      });
      assert.deepStrictEqual(pending.get(0), { invalidate: true });

      const pendingExt = new Map();
      const keptChanged = Array.from({ length: 600 }, (_, i) => `c/${i}.ts`);
      const firstExt = Array.from({ length: 300 }, (_, i) => `e1/${i}.ts`);
      const secondExt = Array.from({ length: 300 }, (_, i) => `e2/${i}.ts`);
      bufferResidentCheckEntryRequests(pendingExt, checks, {
        changed: keptChanged,
        external: firstExt,
      });
      bufferResidentCheckEntryRequests(pendingExt, checks, {
        external: secondExt,
      });
      assert.deepStrictEqual(pendingExt.get(0), { invalidate: true });
    }

    // 11. CompilerProjectSelection.read: resolvedProject + -p valid & invalid guard paths
    {
      const projDir = path.join(root, "sel-proj");
      fs.mkdirSync(projDir, { recursive: true });
      const tsconfig = path.join(projDir, "tsconfig.json");
      fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions: {} }));
      const resolvedProject = {
        path: tsconfig,
        root: projDir,
        compilerOptions: {},
        identity: { physicalProjectRoot: projDir },
      } as unknown as Parameters<
        typeof CompilerProjectSelection.read
      >[0]["resolvedProject"];

      const validSel = CompilerProjectSelection.read({
        cwd: projDir,
        resolvedProject,
        passthrough: ["-p", "tsconfig.json"],
      });
      assert.deepStrictEqual(validSel.projectGuard, ["-p", tsconfig]);

      const unsafeSel = CompilerProjectSelection.read({
        cwd: projDir,
        resolvedProject,
        passthrough: ["-p", "tsconfig.json", "--notARealCompilerFlag"],
      });
      assert.deepStrictEqual(unsafeSel.projectGuard, []);
    }

    // 12. observeLexicalPackagePath: postMessage error retires worker & onEnd forget callback
    {
      let terminated = 0;
      const slot1: {
        worker?: { instance: never; optionsKey: string };
        unavailable: boolean;
      } = { unavailable: false };
      const errResult = observeLexicalPackagePath(
        path.join(root, "index.js"),
        "pkg",
        undefined,
        {
          supportsRequestHooks: true,
          state: slot1,
          start() {
            return {
              postMessage() {
                throw new Error("transport broken");
              },
              async terminate() {
                terminated++;
                return 0;
              },
            };
          },
          wait: () => "ok",
        },
      );
      assert.strictEqual(errResult, undefined);
      assert.strictEqual(slot1.unavailable, true);
      assert.strictEqual(slot1.worker, undefined);
      assert.strictEqual(terminated, 1);

      let capturedOnEnd: (() => void) | undefined;
      const slot2: {
        worker?: { instance: never; optionsKey: string };
        unavailable: boolean;
      } = { unavailable: false };
      const okResult = observeLexicalPackagePath(
        path.join(root, "index.js"),
        "pkg",
        undefined,
        {
          supportsRequestHooks: true,
          state: slot2,
          start(_options, onEnd) {
            capturedOnEnd = onEnd;
            return {
              postMessage(message) {
                message.reply.postMessage({
                  selected: path.join(root, "resolved.js"),
                  conditionsApplied: true,
                });
              },
              async terminate() {
                return 0;
              },
            };
          },
          wait: () => "ok",
        },
      );
      assert.strictEqual(okResult, path.join(root, "resolved.js"));
      assert.notStrictEqual(slot2.worker, undefined);
      capturedOnEnd!();
      assert.strictEqual(slot2.worker, undefined);
      assert.strictEqual(slot2.unavailable, true);
    }

    // 13. resolveOwningProjectConfig: cached config reuse, stale expansion eviction, unreadable config
    {
      const ownDir = path.join(root, "own-proj");
      fs.mkdirSync(ownDir, { recursive: true });
      const tsconfig = path.join(ownDir, "tsconfig.json");
      const srcFile = path.join(ownDir, "a.ts");
      fs.writeFileSync(srcFile, "export const x = 1;\n");
      fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions: {} }));

      const configs = new Map();
      const expansions = new Map();
      // First lookup populates configs cache; second hits kept.signature === signature.
      assert.strictEqual(
        resolveOwningProjectConfig({
          tsconfig,
          file: srcFile,
          configs,
          expansions,
        }),
        tsconfig,
      );
      assert.strictEqual(configs.has(tsconfig), true);
      assert.strictEqual(
        resolveOwningProjectConfig({
          tsconfig,
          file: srcFile,
          configs,
          expansions,
        }),
        tsconfig,
      );

      // Stale expansion with mismatched signature is evicted on discovered role.
      expansions.set(tsconfig, {
        signature: "stale-sig",
        roots: [],
        complete: true,
      });
      assert.strictEqual(
        resolveOwningProjectConfig({
          tsconfig,
          file: srcFile,
          configs,
          expansions,
        }),
        tsconfig,
      );
      assert.strictEqual(expansions.has(tsconfig), false);

      // Missing/unreadable config triggers configSignature catch & readJsoncFile catch.
      const missingConfig = path.join(ownDir, "gone.json");
      assert.strictEqual(
        resolveOwningProjectConfig({
          tsconfig: missingConfig,
          file: srcFile,
          configs,
          expansions,
        }),
        missingConfig,
      );
    }

    // 14. OwnedTempDirectory.collect: missing parent returns cleanly
    {
      OwnedTempDirectory.collect(path.join(root, "no-such-parent"));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
