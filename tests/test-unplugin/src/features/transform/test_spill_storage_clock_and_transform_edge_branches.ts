import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ITtscCompilerTransformation } from "ttsc";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TERMINAL_TRANSFORM_GENERATIONS } from "../../../../../packages/unplugin/src/core/transform/cache/TERMINAL_TRANSFORM_GENERATIONS";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { filesystemClockReferences } from "../../../../../packages/unplugin/src/core/transform/clock/filesystemClockReferences";
import { filesystemListingDevices } from "../../../../../packages/unplugin/src/core/transform/clock/filesystemListingDevices";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { reportSuccessDiagnostics } from "../../../../../packages/unplugin/src/core/transform/diagnostics/reportSuccessDiagnostics";
import { TtscUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscUnstableGenerationError";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { userStateDirectory } from "../../../../../packages/unplugin/src/core/transform/filesystem/userStateDirectory";
import { pluginSourceState } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceState";
import { preparePluginBuildEnvironments } from "../../../../../packages/unplugin/src/core/transform/inputs/preparePluginBuildEnvironments";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { openLinuxDirectoryObserver } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/openLinuxDirectoryObserver";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { matchesUniversalHostInputTrees } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputTrees";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies spill storage error recovery, clock/state directory edge branches,
 * plugin-source unavailability, tracker guards, and precompilation
 * supersession.
 *
 * 1. Exercise `TransformOutputSpill` open failure, write failure, truncated read,
 *    and named-file Windows-style release cleanup via injected storage
 *    boundaries.
 * 2. Exercise `refreshFilesystemClockReference` directory-stat refusal,
 *    `userStateDirectory` segment refusal and `create=false`, and unavailable
 *    `pluginSourceState` / `matchesUniversalHostInputTrees` environments.
 * 3. Exercise `transformTtsc` precompilation fresh-capture return and terminal
 *    unstable-generation supersession during environment preparation.
 * 4. Exercise `createProjectMutationTracker` outside-root and TOCTOU identity
 *    guards, `getWatchBroker` stdin error callback, `openBrokeredWatch` and
 *    `subscribeLinuxDirectoryWatch` close-before-throw guards, and
 *    `openLinuxDirectoryObserver` mid-scan close guard.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production spill storage, clock refresh, user-state directory, plugin-source state, precompilation coordinator, project tracker, brokered watch, and Linux watch helpers over injected filesystem/process boundaries.
 * @evidence contracts/testing.md#independent-expectations Verifies exact cleanup of allocated directories, thrown truncation errors, preserved in-memory text, withheld listing devices, null/false fail-closed verdicts, and zero duplicate error callbacks.
 * @evidence contracts/testing.md#distinguishing-cases Separates open failure, write failure, truncated read, named-file unlink refusal, unavailable build environment, superseded precompilation, outside-root vs TOCTOU excluded paths, stdin write error, and closed-before-throw callback scopes.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories and supplied helper processes; starts no child process, compiler, or native watcher and restores shared broker/helper state in `finally`.
 */
export async function test_spill_storage_clock_and_transform_edge_branches(): Promise<void> {
  const ledger = new TestFailureLedger();

  await ledger.rowAsync(
    "TransformOutputSpill handles open failure, write failure, truncated read, and named-file close cleanup",
    async () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/main.ts": "export const value = 1;\n",
      });
      const tsconfig = path.join(root, "tsconfig.json");
      const policy = readProjectMembershipPolicy(tsconfig);
      const largeText = "a".repeat(8 * 1024 * 1024 + 64);
      const makeCached = (): TtscCachedProjectTransform => ({
        authority: GenerationAuthority.REUSABLE,
        inputHashes: {},
        membershipPolicy: policy,
        projectRoot: root,
        tsconfig,
        result: {
          type: "success",
          typescript: { "src/main.ts": largeText },
        },
      });
      const baseStorage: NonNullable<
        Parameters<typeof TransformOutputSpill.retain>[2]
      > = {
        openSync: fs.openSync,
        writeFile: promisify(fs.writeFile),
        readSync: fs.readSync,
        closeSync: fs.closeSync,
        unlinkSync: fs.unlinkSync,
        rmdirSync: fs.rmdirSync,
      };

      // 1a. openSync failure cleans up allocated directory and keeps in-memory result.
      let openedFile: string | undefined;
      const openFailCached = makeCached();
      await TransformOutputSpill.retain(openFailCached, () => true, {
        ...baseStorage,
        openSync: (file) => {
          openedFile = file;
          throw Object.assign(new Error("EMFILE"), { code: "EMFILE" });
        },
      });
      assert.ok(openedFile !== undefined);
      assert.equal(
        fs.existsSync(path.dirname(openedFile)),
        false,
        "allocated spill directory must be removed when openSync fails",
      );
      assert.equal(
        TransformOutputSpill.read(
          openFailCached.result as Extract<
            TtscCachedProjectTransform["result"],
            { type: "success" }
          >,
          "src/main.ts",
        ),
        undefined,
      );
      TransformOutputSpill.release(openFailCached.result);

      // 1b. writeFile failure closes descriptor and keeps in-memory result.
      let closedOnWriteFail = 0;
      const writeFailCached = makeCached();
      await TransformOutputSpill.retain(writeFailCached, () => true, {
        ...baseStorage,
        writeFile: async () => {
          throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
        },
        closeSync: (fd) => {
          closedOnWriteFail += 1;
          fs.closeSync(fd);
        },
      });
      assert.equal(closedOnWriteFail, 1);
      TransformOutputSpill.release(writeFailCached.result);

      // 1c. Named-file fallback (unlinkSync refuses while open) + truncated read + close removal.
      let spillPath: string | undefined;
      let unlinkAttempts = 0;
      const namedCached = makeCached();
      await TransformOutputSpill.retain(namedCached, () => true, {
        ...baseStorage,
        openSync: (file, flags) => {
          spillPath = file;
          return fs.openSync(file, flags);
        },
        unlinkSync: (file) => {
          unlinkAttempts += 1;
          if (unlinkAttempts === 1) {
            throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
          }
          fs.unlinkSync(file);
        },
        readSync: () => 0,
      });
      assert.ok(spillPath !== undefined);
      assert.equal(
        fs.existsSync(spillPath),
        true,
        "named fallback file survives open-unlink refusal",
      );
      assert.throws(
        () =>
          TransformOutputSpill.read(
            namedCached.result as Extract<
              TtscCachedProjectTransform["result"],
              { type: "success" }
            >,
            "src/main.ts",
          ),
        /truncated spilled module/,
      );
      TransformOutputSpill.release(namedCached.result);
      assert.equal(
        unlinkAttempts,
        2,
        "release must unlink the named fallback file",
      );
      assert.equal(
        fs.existsSync(spillPath),
        false,
        "named fallback file must be removed on release",
      );
      assert.equal(
        fs.existsSync(path.dirname(spillPath)),
        false,
        "named fallback directory must be removed on release",
      );
    },
  );

  ledger.row(
    "refreshFilesystemClockReference withholds listing-device admission when referenceDirectory lstat fails",
    () => {
      const root = TestProject.tmpdir("ttsc-clock-dir-lstat-fail-");
      const referenceDirectory = TestProject.tmpdir("ttsc-clock-ref-");
      const filesystem = {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        lstat: (location: string) => {
          if (path.resolve(location) === path.resolve(referenceDirectory)) {
            throw Object.assign(new Error("EACCES"), { code: "EACCES" });
          }
          return DEFAULT_FILESYSTEM_OPERATIONS.lstat(location);
        },
      };
      refreshFilesystemClockReference(referenceDirectory, filesystem, root);
      assert.ok(
        filesystemClockReferences(filesystem).size >= 1,
        "probe stamp still establishes clock reference",
      );
      assert.equal(
        filesystemListingDevices(filesystem).size,
        0,
        "listing device cannot be admitted when directory lstat failed",
      );
    },
  );

  ledger.row(
    "userStateDirectory refuses non-directory segments and accepts absent segments when create is false",
    () => {
      const root = TestProject.tmpdir("ttsc-user-state-edge-");
      const base = userStateDirectory(undefined, root, true);
      assert.ok(base !== undefined);
      const blockedName = `blocked-file-${process.pid}-${Date.now()}`;
      const blockedPath = path.join(base, blockedName);
      fs.writeFileSync(blockedPath, "not a directory\n");
      try {
        assert.equal(
          userStateDirectory(blockedName, root, true),
          undefined,
          "a regular file at the segment path must be refused when create=true",
        );
        assert.equal(
          userStateDirectory(blockedName, root, false),
          undefined,
          "a regular file at the segment path must be refused when create=false",
        );
        const absentName = `absent-segment-${process.pid}-${Date.now()}`;
        const absentPath = userStateDirectory(absentName, root, false);
        assert.equal(absentPath, path.join(base, absentName));
        assert.equal(
          fs.existsSync(absentPath!),
          false,
          "create=false must not materialize an absent segment",
        );
      } finally {
        fs.rmSync(blockedPath, { force: true });
      }
    },
  );

  await ledger.rowAsync(
    "pluginSourceState returns null on read error and matchesUniversalHostInputTrees rejects undefined environment",
    async () => {
      const root = TestProject.createProject({
        "plugin/go.mod": "module example.com/p\n",
        "plugin/main.go": "package main\n",
      });
      const pluginDir = path.join(root, "plugin");
      const throwingFs = {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        buildEnvironments: {
          cachedAll: () => new Map<string, string | undefined>(),
          prepare: async () => "prepared",
          read: () => {
            throw new Error("boom");
          },
        },
      };
      assert.equal(
        pluginSourceState(pluginDir, undefined, root, throwingFs),
        null,
      );

      const undefinedEnvFs = {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        buildEnvironments: {
          cachedAll: () =>
            new Map<string, string | undefined>([[pluginDir, undefined]]),
          prepare: async () => "prepared",
          read: () => "prepared",
        },
      };
      const result: TtscCachedProjectTransform["result"] = {
        type: "success",
        typescript: {},
        pluginSources: { [pluginDir]: "digest" },
      };
      TRANSFORM_RESULT_FILESYSTEM.set(result, undefinedEnvFs);
      await preparePluginBuildEnvironments(result, undefinedEnvFs);
      const cached = {
        authority: GenerationAuthority.REUSABLE,
        inputHashes: {},
        membershipPolicy: {
          excludedDirectories: [],
          inputExtensions: [".ts"],
          sources: [],
        },
        projectRoot: root,
        result,
        tsconfig: path.join(root, "tsconfig.json"),
      } as TtscCachedProjectTransform;
      assert.equal(
        matchesUniversalHostInputTrees(cached, {
          covered: new Set(),
          entries: new Map(),
          missing: new Map(),
          trees: new Map([[pluginDir, "digest"]]),
        }),
        false,
      );
      reportSuccessDiagnostics(
        {
          ...cached,
          result: {
            type: "success",
            typescript: {},
            diagnostics: [
              {
                category: "warning",
                code: 1,
                file: "src/main.ts",
                line: 1,
                character: 1,
                messageText: "unit diagnostic default notice",
              },
            ],
          },
        },
        undefined,
      );
    },
  );

  await ledger.rowAsync(
    "transformTtsc precompilation stops cleanly on fresh capture and on superseded unstable generation",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "app/tsconfig.json": '{"include":["src"]}\n',
          "app/src/a.ts": "export const a = 1;\n",
          "lib/tsconfig.json": '{"include":["src"]}\n',
          "lib/src/b.ts": "export const b = 2;\n",
          "plugin/go.mod": "module example.com/p\n",
          "plugin/main.go": "package main\n",
        }),
      );
      const appFile = path.join(root, "app", "src", "a.ts");
      const libFile = path.join(root, "lib", "src", "b.ts");
      const libTsconfig = path.join(root, "lib", "tsconfig.json");
      const pluginDir = path.join(root, "plugin");

      // 5a. Fresh precompilation captures lib project and returns undefined without delivering.
      let libCompiled = false;
      let finishLib!: () => void;
      const libDone = new Promise<void>((resolve) => {
        finishLib = resolve;
      });
      const cacheA = createTtscTransformCache({
        compile: async ({ tsconfig }): Promise<ITtscCompilerTransformation> => {
          if (
            tsconfig !== undefined &&
            path.resolve(tsconfig) === path.resolve(libTsconfig)
          ) {
            libCompiled = true;
            finishLib();
            return {
              type: "success",
              typescript: { "src/b.ts": "export const b = 20;\n" },
            };
          }
          return {
            type: "success",
            typescript: { "src/a.ts": "export const a = 10;\n" },
          };
        },
        watch: () => ({ close: () => undefined }),
      });
      try {
        const optionsA = resolveOptions({
          precompile: [libFile],
        });
        const delivered = await transformTtsc(
          appFile,
          "export const a = 1;\n",
          optionsA,
          undefined,
          cacheA,
        );
        assert.equal(delivered?.code, "export const a = 10;\n");
        await libDone;
        // Let precompilation promise settle cleanly.
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(libCompiled, true);
      } finally {
        resetTtscTransformCache(cacheA);
      }

      // 5b. Precompilation encountering a cached TtscUnstableGenerationError superseded during prepare.
      let prepareEntered!: () => void;
      const prepared = new Promise<void>((resolve) => {
        prepareEntered = resolve;
      });
      let libKey!: string;
      const cacheB = createTtscTransformCache({
        buildEnvironments: {
          cachedAll: () => new Map<string, string | undefined>(),
          read: () => "prepared-env",
          prepare: async () => {
            cacheB.delete(libKey);
            prepareEntered();
            return "prepared-env";
          },
        },
        compile: async () => ({
          type: "success",
          typescript: { "src/a.ts": "export const a = 10;\n" },
        }),
        watch: () => ({ close: () => undefined }),
      });
      try {
        const optionsB = resolveOptions({ precompile: [libFile] });
        libKey = createTransformCacheKey({
          aliasPaths: {},
          compilerOptions: optionsB.compilerOptions,
          plugins: optionsB.plugins,
          projectRoot: path.dirname(libTsconfig),
          tsconfig: libTsconfig,
        });
        const unstableCached: TtscCachedProjectTransform = {
          authority: GenerationAuthority.INCOMPLETE,
          inputHashes: {},
          membershipPolicy: readProjectMembershipPolicy(libTsconfig),
          projectRoot: path.dirname(libTsconfig),
          tsconfig: libTsconfig,
          result: {
            type: "success",
            typescript: {},
            pluginSources: { [pluginDir]: "digest" },
          },
        };
        const stalePromise = Promise.resolve(unstableCached);
        TERMINAL_TRANSFORM_GENERATIONS.set(
          stalePromise,
          new TtscUnstableGenerationError("unstable", {
            cached: unstableCached,
            declaredInputs: undefined,
            inputStates: new Map(),
            projectInputHashes: {},
            projectWalkComplete: false,
            projectWalkFailures: "",
          }),
        );
        cacheB.set(libKey, stalePromise);
        const delivered = await transformTtsc(
          appFile,
          "export const a = 1;\n",
          optionsB,
          undefined,
          cacheB,
        );
        assert.equal(delivered?.code, "export const a = 10;\n");
        await prepared;
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(
          cacheB.has(libKey),
          false,
          "superseded precompilation must exit without reviving the deleted key",
        );
      } finally {
        resetTtscTransformCache(cacheB);
      }
    },
  );

  await ledger.rowAsync(
    "createProjectMutationTracker retains outside-root and TOCTOU-changed excluded directory events",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "tsconfig.json": '{"include":["src"]}\n',
          "src/main.ts": "export const a = 1;\n",
          "node_modules/pkg/index.ts": "export const p = 1;\n",
        }),
      );
      const excludedDir = path.join(root, "node_modules");
      let listener:
        | ((eventType: string, filename: string | null) => void)
        | undefined;
      let excludedLstats = 0;
      const filesystem = {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        caseSensitive: () => true,
        lstat: (location: string) => {
          const stat = DEFAULT_FILESYSTEM_OPERATIONS.lstat(location);
          if (path.resolve(location) === path.resolve(excludedDir)) {
            excludedLstats += 1;
            if (excludedLstats % 2 === 0) {
              return Object.assign(
                Object.create(Object.getPrototypeOf(stat)),
                stat,
                {
                  ino: stat.ino + 1n,
                },
              ) as typeof stat;
            }
          }
          return stat;
        },
        watch: (
          _directory: string,
          onEvent: (eventType: string, filename: string | null) => void,
        ) => {
          listener = onEvent;
          return { close: () => undefined };
        },
      };
      const policy = readProjectMembershipPolicy(
        path.join(root, "tsconfig.json"),
      );
      const tracker = await createProjectMutationTracker(
        [{ path: root, relevant: true, signature: "" }],
        new Set([path.join(root, "src", "main.ts")]),
        filesystem,
        policy,
      );
      try {
        assert.ok(listener !== undefined);
        // Outside-root relative path hits excludedFromWalk line 179.
        listener("rename", path.join("..", "outside.ts"));
        assert.ok(tracker.changes.size >= 1);
        tracker.changes.clear();
        tracker.membershipChanged = false;

        // TOCTOU inode flip between before/after lstat hits excludedFromWalk line 195.
        tracker.unverified = false;
        listener("rename", path.join("node_modules", "pkg", "gone.ts"));
        assert.ok(excludedLstats >= 2);
        assert.equal(
          tracker.unverified,
          true,
          "TOCTOU-changed excluded parent must withdraw verification authority",
        );
        assert.equal(
          tracker.changes.has(
            path.join(root, "node_modules", "pkg", "gone.ts"),
          ),
          true,
          "TOCTOU-changed excluded parent must stay conservatively recorded",
        );
      } finally {
        tracker.close();
      }
    },
  );

  await ledger.rowAsync(
    "getWatchBroker fails registrations on stdin write error and openBrokeredWatch guards closed-before-throw abandon",
    async () => {
      const helpers = supplyWatchHelpers();
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-broker-edge-"),
      );
      try {
        // 7a. stdin.write error callback fails live registrations and stops helper.
        const brokered = helpers.startBroker();
        let failedCount = 0;
        const watchA = openBrokeredWatch([{ directory: root }], {
          allEvents: true,
          drains: false,
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          sink: {
            event: () => undefined,
            failed: () => {
              failedCount += 1;
            },
            gap: () => undefined,
            unattributed: () => undefined,
            unproven: () => undefined,
          },
        });
        brokered.child.stdin.write = ((
          _chunk: unknown,
          callback?: (error?: Error | null) => void,
        ) => {
          callback?.(new Error("EPIPE"));
          return false;
        }) as never;
        assert.equal(
          brokered.current.transport!.send({ id: 99, op: "remove" }),
          true,
        );
        assert.equal(failedCount, 1);
        assert.equal(brokered.child.kills, 1);
        assert.equal(WATCH_BROKER.current, undefined);
        watchA.close();

        // 7b. Sink closes its own watch and then throws -> abandon sees missing registration.
        const brokered2 = helpers.startBroker();
        let failedCount2 = 0;
        let watchB!: ReturnType<typeof openBrokeredWatch>;
        watchB = openBrokeredWatch([{ directory: root }], {
          allEvents: true,
          drains: false,
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          sink: {
            event: () => {
              watchB.close();
              throw new Error("sink closed then threw");
            },
            failed: () => {
              failedCount2 += 1;
            },
            gap: () => undefined,
            unattributed: () => undefined,
            unproven: () => undefined,
          },
        });
        const active = [...brokered2.current.registrations.values()][0]!;
        active.sink.event(root, "a.ts", "change");
        assert.equal(
          failedCount2,
          0,
          "abandon must no-op when sink already closed its registration",
        );
      } finally {
        helpers.dispose();
      }
    },
  );

  await ledger.rowAsync(
    "openLinuxDirectoryObserver guards mid-scan close and subscribeLinuxDirectoryWatch guards close-before-throw",
    async () => {
      const helpers = supplyWatchHelpers();
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "sub/nested/a.ts": "export const a = 1;\n",
        }),
      );
      try {
        // 8a. subscribeLinuxDirectoryWatch: listener closes subscription then throws.
        const linuxHelper = helpers.startLinuxHelper();
        let onErrors = 0;
        let sub!: ReturnType<typeof subscribeLinuxDirectoryWatch>;
        sub = subscribeLinuxDirectoryWatch(
          root,
          () => {
            sub.close();
            throw new Error("listener closed then threw");
          },
          () => {
            onErrors += 1;
          },
        );
        await linuxHelper.say({ id: 1, ready: true });
        assert.equal(await sub.ready, true);
        await linuxHelper.say({ id: 1, name: "a.ts", type: "change" });
        assert.equal(
          onErrors,
          0,
          "released subscription must not invoke onError after listener closes then throws",
        );

        // 8b. openLinuxDirectoryObserver: closing observer during scan returns early on next entry.
        const linuxHelper2 = helpers.startLinuxHelper();
        let observer!: ReturnType<typeof openLinuxDirectoryObserver>;
        let closeDuringScan = false;
        observer = openLinuxDirectoryObserver(
          root,
          () => true,
          () => undefined,
          () => undefined,
          {
            lstat: (location: string) => fs.lstatSync(location),
            readdir: (directory: string) => {
              const entries = fs.readdirSync(directory, {
                withFileTypes: true,
              });
              if (closeDuringScan && path.resolve(directory) === root) {
                observer.close();
              }
              return entries;
            },
            stat: (location: string) =>
              fs.statSync(location, { throwIfNoEntry: false }),
          },
        );
        await linuxHelper2.say({ id: 1, ready: true });
        await linuxHelper2.say({ id: 2, ready: true });
        await linuxHelper2.say({ id: 3, ready: true });
        await observer.ready;
        closeDuringScan = true;
        observer.track(root, true);
      } finally {
        helpers.dispose();
      }
    },
  );

  ledger.throwIfFailed(
    "spill storage, clock, state directory, precompilation, and tracker edge branches failed",
  );
}
