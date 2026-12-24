import {
  TestFailureLedger,
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

import { fallbackToolDirectory } from "../../../../packages/unplugin/lib/core/bridge/fallbackToolDirectory.mjs";
import { hostToolDirectory } from "../../../../packages/unplugin/lib/core/bridge/hostToolDirectory.mjs";
import { projectRecordFile } from "../../../../packages/unplugin/lib/core/bridge/projectRecordFile.mjs";
import { projectSignals } from "../../../../packages/unplugin/lib/core/bridge/projectSignals.mjs";
import { readProjectRecordFile } from "../../../../packages/unplugin/lib/core/bridge/readProjectRecordFile.mjs";
import { waitFor } from "../../../utils/src/internal/waitFor";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { MYTYPE_V2 } from "../internal/unplugin/internal/adapter-webpack/MYTYPE_V2";
import { createTypeEdgeProject } from "../internal/unplugin/internal/adapter-webpack/createTypeEdgeProject";
import { programRuns } from "../internal/unplugin/internal/real-native-envelope/programRuns";

/**
 * Verifies one Vite watcher reuses native work and follows its project's signal
 * from the primary record to the fallback and back.
 *
 * 1. Capture the primary registration and rebuild without a compiler edit. Then
 *    require a declaration-only edit to arrive through the signal beside the
 *    primary record.
 * 2. Block the primary record and edit the declaration again. The delivery must
 *    leave its record, and the signal beside it, in the fallback.
 * 3. Edit only a compiler input with the fallback active, then restore the primary
 *    and confirm another compiler-only edit uses the restored channel.
 * 4. Close each build result and the watcher, then observe the worker's exit.
 *
 * @evidence contracts/testing.md#behavioral-verification One public Vite watch build receives real host-file and signal invalidations. Rollup exposes the invalidation of the exact path before the accepted build starts, along with the build's watch files and cached transform dependencies.
 * @evidence contracts/testing.md#independent-expectations Authored interface fields determine output markers. The scripted native fixture appends one byte per transform. Equal output and the same count prove the host-only edit reused the generation.
 * @evidence contracts/testing.md#distinguishing-cases Primary notification, warm reuse, refused primary, a fallback notification and restored primary each finish through an actual host build. Direct registration of the declaration or of a record would defeat the notification check, so neither may be watched.
 * @evidence contracts/testing.md#execution-ownership The registry joins the contained child. Direct units own persistence, work-free generation reuse and bridge scheduling. The watcher observes its completed builds and original close hook inside the child.
 * @evidence contracts/e2e.md#necessary-boundary The native declaration observation must cross the signal file into the real Vite/Rollup watcher and invalidate the cached delivery.
 * @evidence contracts/e2e.md#shared-execution One small type-edge project, one adapter and one watcher span all phases. Edits change the compiler input only when a new Program is expected.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity All mutations occur in the child's owned allocation. Build results close before their END is accepted. The parent has one deadline for the contained process and retains the allocation and shared cache if retirement is unknown.
 * @evidence contracts/e2e.md#preserved-coverage Primary, fallback and restored publications keep their literal outputs and held primary bytes under unplugin.vite-watch-record-recovery. The prepared watcher covers the notification chain and native retirement; unplugin.vite-native-paths and unplugin.source-maps retain the distinct value, alias and map receipts.
 */
export async function case_vite_build_record_recovery(): Promise<void> {
  const allocation = TestProject.tmpdir("ttsc-vite-record-recovery-");
  const cwd = TestProject.physicalPath(allocation);
  TestUnpluginProject.ensureSharedCacheDir();
  const result = await OwnedE2eEntry.run({
    entry: path.join(
      import.meta.dirname,
      "../../fixtures/unplugin/vite-record-recovery.mts",
    ),
    args: [cwd],
    execArgv: [
      "--import",
      pathToFileURL(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "config/register-typescript-loader.mjs",
        ),
      ).href,
    ],
    cwd: TestProject.WORKSPACE_ROOT,
    env: { ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd },
    signal: AbortSignal.timeout(900_000),
    observeRetirement: (state) => {
      if (state !== "unknown") return;
      const reason = "Vite record recovery worker retirement is unknown";
      TestProject.retainTemporaryDirectory(allocation, reason);
      TestProject.retainSharedPluginCache(reason);
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0);
}

export namespace case_vite_build_record_recovery {
  interface Observation {
    code: string;
    watchFiles: string[];
    runs: number;
  }

  interface Phase {
    invalidated?: string;
    result?: Observation;
  }

  /** Execute the original host watcher inside the worker-owned directory. */
  export async function run(): Promise<void> {
    const runLog = path.join(process.cwd(), "program-runs");
    const probe = path.join(process.cwd(), "host-only.txt");
    fs.writeFileSync(probe, "original\n");
    const root = TestProject.physicalPath(
      createTypeEdgeProject(true, false, runLog),
    );
    const tsconfig = path.join(root, "tsconfig.json");
    const declaration = path.join(root, "src/mytype.ts");
    const primary = projectRecordFile(
      hostToolDirectory(process.cwd()),
      tsconfig,
    );
    const fallbackRoot = fallbackToolDirectory(process.cwd());
    assert.ok(fallbackRoot, "the private host must admit fallback storage");
    const fallback = projectRecordFile(fallbackRoot, tsconfig);
    const primarySignal = projectSignals.ofProject(primary);
    const fallbackSignal = projectSignals.ofProject(fallback);
    const held = primary + ".held";
    const vite = await TestUnpluginRuntime.loadUnpluginAdapter("vite");
    const failures = new TestFailureLedger();
    const failure = "Vite record watch and retirement";
    let phase: Phase = {};
    let invalidations = new Set<string>();
    let active:
      | {
          phase: Phase;
          invalidations: ReadonlySet<string>;
          code?: string;
          output?: Observation;
        }
      | undefined;
    let requestingClose = false;
    let closes = 0;
    let closeHooks = 0;
    let restored = false;
    const start = (): void => {
      if (active !== undefined) return;
      active = { phase, invalidations };
      invalidations = new Set();
    };
    const watcher = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        minify: false,
        rollupOptions: { input: TestUnpluginProject.mainFile(root) },
        watch: {
          onInvalidate(file) {
            invalidations.add(path.normalize(file));
          },
        },
        write: false,
      },
      plugins: [
        vite(),
        {
          name: "observe-project-record",
          buildStart() {
            // Vite may admit its first build before it returns the watcher.
            start();
            this.addWatchFile(probe);
          },
          buildEnd(error) {
            if (error) failures.add(error);
          },
          closeWatcher() {
            closeHooks += 1;
          },
          generateBundle(_options, bundle) {
            assert.ok(active, "Vite generated outside an admitted watch build");
            active.code = TestUnpluginProject.collectRollupOutputCode(
              Object.values(bundle),
            );
          },
        },
      ],
    });
    assert.ok(
      !Array.isArray(watcher) && "on" in watcher,
      "Vite must open a watcher",
    );
    watcher.on("close", () => {
      closes += 1;
      if (!requestingClose || active !== undefined)
        failures.add(
          new Error("Vite closed outside an idle retirement request"),
        );
    });
    watcher.on("event", async (event) => {
      if (event.code === "START") {
        start();
      } else if (event.code === "END") {
        const ended = active;
        active = undefined;
        if (
          ended?.output &&
          ended.phase === phase &&
          (phase.invalidated === undefined ||
            ended.invalidations.has(phase.invalidated))
        )
          phase.result ??= ended.output;
      } else if (event.code === "BUNDLE_END" || event.code === "ERROR") {
        if (event.code === "BUNDLE_END") {
          failures.capture(() => {
            assert.ok(active && active.code !== undefined);
            const watchFiles = new Set(
              event.result.watchFiles.map((file) => path.normalize(file)),
            );
            // Rollup also watches transform dependencies from reused modules.
            for (const module of event.result.cache?.modules ?? [])
              for (const file of module.transformDependencies)
                watchFiles.add(path.normalize(file));
            active.output = {
              code: active.code,
              watchFiles: [...watchFiles],
              runs: programRuns(runLog),
            };
          });
        } else failures.add(event.error);
        try {
          await event.result?.close();
        } catch (error) {
          failures.add(error);
        }
      }
    });

    const expectInvalidation = (file: string): void => {
      phase = { invalidated: file };
      invalidations.clear();
    };
    // A later watch phase settles in seconds; two minutes absorbs a loaded
    // host. The initial build may also compile the native producer from a cold
    // Go cache, which takes minutes.
    const phaseTimeout = 120_000;
    const coldBuildTimeout = 600_000;
    const verifyBuild = async (
      name: string,
      record: string,
      signals: readonly string[],
      output: RegExp,
      runs: number,
      timeout: number = phaseTimeout,
    ): Promise<Buffer> => {
      await waitFor(
        () => phase.result !== undefined,
        `Vite watch build after ${name}`,
        {
          check: () => failures.throwIfFailed(failure),
          // A missed watch build fails with its phase name, not the parent's
          // whole-case abort.
          signal: AbortSignal.timeout(timeout),
        },
      );
      failures.throwIfFailed(failure);
      const { code, watchFiles, runs: observed } = phase.result!;
      assert.match(code, output, name);
      assert.deepEqual(
        [primary, fallback, primarySignal, fallbackSignal].filter((file) =>
          watchFiles.includes(file),
        ),
        signals,
        name,
      );
      assert.equal(watchFiles.includes(declaration), false, name);
      assert.equal(observed, runs, `${name} fixture transform count`);
      assert.equal(fs.statSync(record).isFile(), true, name);
      const proof = readProjectRecordFile(record);
      assert.ok(proof?.inputs[declaration], name);
      assert.equal(proof.privateStorage === true, record === fallback, name);
      console.log(`Vite watch ${name}: ${runs} fixture transforms`);
      return fs.readFileSync(record);
    };

    await failures.run(
      async () => {
        const original = await verifyBuild(
          "initial",
          primary,
          [primarySignal],
          /ID: STRING/,
          1,
          coldBuildTimeout,
        );
        assert.equal(fs.existsSync(fallback), false);

        expectInvalidation(probe);
        // Rollup END can precede native watch readiness for new paths.
        let attempts = 0;
        await waitFor(
          () => {
            if (
              phase.result ||
              invalidations.has(probe) ||
              active?.invalidations.has(probe)
            )
              return true;
            assert.ok(
              attempts < 100,
              "Vite never invalidated the host-only file",
            );
            fs.appendFileSync(probe, `watch readiness ${++attempts}\n`);
            return false;
          },
          "Vite host-only invalidation",
          { check: () => failures.throwIfFailed(failure) },
        );
        const warm = await verifyBuild(
          "warm",
          primary,
          [primarySignal],
          /ID: STRING/,
          1,
        );
        assert.deepEqual(warm, original);

        expectInvalidation(primarySignal);
        fs.writeFileSync(
          declaration,
          "export interface MyType { initial: boolean }\n",
        );
        const primaryNotified = await verifyBuild(
          "primary notification",
          primary,
          [primarySignal],
          /INITIAL: BOOLEAN/,
          2,
        );
        assert.notDeepEqual(primaryNotified, original);

        // Only the record is blocked. The signal the last build watched still
        // moves, and the build it starts delivers into the fallback.
        expectInvalidation(primarySignal);
        fs.renameSync(primary, held);
        fs.mkdirSync(primary);
        fs.writeFileSync(declaration, MYTYPE_V2);
        const backedUp = await verifyBuild(
          "fallback",
          fallback,
          // A build watches every signal the watcher was handed so far.
          [primarySignal, fallbackSignal],
          /AGE: NUMBER/,
          3,
        );
        assert.deepEqual(fs.readFileSync(held), primaryNotified);
        assert.equal(fs.statSync(primary).isDirectory(), true);
        assert.notDeepEqual(backedUp, original);

        expectInvalidation(fallbackSignal);
        fs.writeFileSync(
          declaration,
          "export interface MyType { active: boolean }\n",
        );
        const notified = await verifyBuild(
          "fallback notification",
          fallback,
          [primarySignal, fallbackSignal],
          /ACTIVE: BOOLEAN/,
          4,
        );
        assert.notDeepEqual(notified, backedUp);
        const fallbackProof = readProjectRecordFile(fallback);
        assert.ok(fallbackProof);

        expectInvalidation(fallbackSignal);
        fs.rmdirSync(primary);
        fs.renameSync(held, primary);
        fs.writeFileSync(
          declaration,
          "export interface MyType { name: string }\n",
        );
        const repaired = await verifyBuild(
          "restored primary",
          primary,
          [primarySignal, fallbackSignal],
          /NAME: STRING/,
          5,
        );
        assert.notDeepEqual(repaired, original);
        assert.notDeepEqual(repaired, notified);
        const earlierFallback = readProjectRecordFile(fallback);
        assert.deepEqual(
          earlierFallback?.inputs[declaration],
          fallbackProof.inputs[declaration],
        );

        expectInvalidation(primarySignal);
        fs.writeFileSync(
          declaration,
          "export interface MyType { ready: boolean }\n",
        );
        const published = await verifyBuild(
          "restored primary notification",
          primary,
          [primarySignal, fallbackSignal],
          /READY: BOOLEAN/,
          6,
        );
        assert.notDeepEqual(published, repaired);
        restored = true;
      },
      [
        () =>
          waitFor(
            () => active === undefined || closes !== 0,
            "last Vite watch build END",
            { signal: AbortSignal.timeout(phaseTimeout) },
          ),
        async () => {
          requestingClose = true;
          await watcher.close();
          assert.equal(closes, 1);
          assert.equal(closeHooks, 1);
        },
        async () => {
          // A leaked handle keeps the loop alive; name it instead of hanging.
          await once(process, "beforeExit", {
            signal: AbortSignal.timeout(phaseTimeout),
          });
          if (restored)
            assert.equal(programRuns(runLog), 6, "native runs after close");
        },
      ],
      failure,
    );
  }
}
