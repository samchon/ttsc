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
 * A build that is already running may read an edit by itself. The bridge then
 * moves no signal, since the output is current, and the edit proves nothing
 * about one. Such a build follows each change of the record, so an edit it took
 * is repeated with another field until one arrives through the signal.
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
    /** The file whose invalidation must start the accepted build. */
    invalidated?: string;
    /** The signal's text before the edit, for a phase that waits for one. */
    signal?: string;
    /** The output of the latest edit. */
    output: RegExp;
    /** Write another edit, after a running build took the last one. */
    repeat?: () => void;
    /** Each build that ended meanwhile, for a phase that fails. */
    builds: string[];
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
    let phase: Phase = { builds: [], output: /ID: STRING/ };
    let repeated = 0;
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
        if (ended?.output === undefined || phase.result !== undefined) return;
        const current = phase.output.test(ended.output.code);
        phase.builds.push(
          `${ended.output.runs} transforms, ${current ? "current" : "earlier"} output, started by ${[...ended.invalidations].map((file) => path.basename(file)).join(", ") || "nothing"}`,
        );
        if (!current) return;
        failures.capture(() => {
          if (
            phase.signal !== undefined &&
            fs.readFileSync(phase.invalidated!, "utf8") === phase.signal
          )
            phase.repeat!();
          else if (
            ended.phase === phase &&
            (phase.invalidated === undefined ||
              ended.invalidations.has(phase.invalidated))
          )
            phase.result = ended.output;
        });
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

    const expectInvalidation = (file: string, next: Partial<Phase>): void => {
      phase = {
        builds: [],
        invalidated: file,
        output: phase.output,
        ...next,
      };
      invalidations.clear();
    };
    /** Edit the declaration alone, and accept only a build `signal` starts. */
    const editDeclaration = (
      signal: string,
      field: string,
      type: "boolean" | "number" | "string",
      before?: () => void,
    ): void => {
      let edits = 0;
      const write = (): void => {
        const name = edits++ === 0 ? field : `${field}${edits}`;
        phase.output = new RegExp(`${name}: ${type}`.toUpperCase());
        fs.writeFileSync(
          declaration,
          `export interface MyType { ${name}: ${type} }\n`,
        );
      };
      expectInvalidation(signal, {
        signal: fs.readFileSync(signal, "utf8"),
        repeat: () => {
          repeated += 1;
          console.log(`Vite watch: a running build took the edit of ${field}`);
          write();
        },
      });
      before?.();
      write();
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
      transforms: number,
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
      ).catch((cause: unknown) => {
        throw new Error(
          `Vite watch ${name} saw these builds:\n${phase.builds.join("\n") || "none"}`,
          { cause },
        );
      });
      failures.throwIfFailed(failure);
      const { code, watchFiles, runs: observed } = phase.result!;
      assert.match(code, phase.output, name);
      const runs = transforms + repeated;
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
          1,
          coldBuildTimeout,
        );
        assert.equal(fs.existsSync(fallback), false);

        expectInvalidation(probe, {});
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
        const warm = await verifyBuild("warm", primary, [primarySignal], 1);
        assert.deepEqual(warm, original);

        editDeclaration(primarySignal, "initial", "boolean");
        const primaryNotified = await verifyBuild(
          "primary notification",
          primary,
          [primarySignal],
          2,
        );
        assert.notDeepEqual(primaryNotified, original);

        // Only the record is blocked. The signal the last build watched still
        // moves, and the build it starts delivers into the fallback.
        editDeclaration(primarySignal, "age", "number", () => {
          fs.renameSync(primary, held);
          fs.mkdirSync(primary);
        });
        const backedUp = await verifyBuild(
          "fallback",
          fallback,
          // A build watches every signal the watcher was handed so far.
          [primarySignal, fallbackSignal],
          3,
        );
        assert.deepEqual(fs.readFileSync(held), primaryNotified);
        assert.equal(fs.statSync(primary).isDirectory(), true);
        assert.notDeepEqual(backedUp, original);

        editDeclaration(fallbackSignal, "active", "boolean");
        const notified = await verifyBuild(
          "fallback notification",
          fallback,
          [primarySignal, fallbackSignal],
          4,
        );
        assert.notDeepEqual(notified, backedUp);
        const fallbackProof = readProjectRecordFile(fallback);
        assert.ok(fallbackProof);

        editDeclaration(fallbackSignal, "name", "string", () => {
          fs.rmdirSync(primary);
          fs.renameSync(held, primary);
        });
        const repaired = await verifyBuild(
          "restored primary",
          primary,
          [primarySignal, fallbackSignal],
          5,
        );
        assert.notDeepEqual(repaired, original);
        assert.notDeepEqual(repaired, notified);
        const earlierFallback = readProjectRecordFile(fallback);
        assert.deepEqual(
          earlierFallback?.inputs[declaration],
          fallbackProof.inputs[declaration],
        );

        // The fallback's signal moves once more now that the primary record
        // has the module, and starts a build that this edit may meet.
        editDeclaration(primarySignal, "ready", "boolean");
        const published = await verifyBuild(
          "restored primary notification",
          primary,
          [primarySignal, fallbackSignal],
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
            assert.equal(
              programRuns(runLog),
              6 + repeated,
              "native runs after close",
            );
        },
      ],
      failure,
    );
  }
}
