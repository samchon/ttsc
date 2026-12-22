import {
  TestFailureLedger,
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { projectSignals } from "../../../../packages/unplugin/lib/core/bridge/projectSignals.js";
import { readProjectRecordFile } from "../../../../packages/unplugin/lib/core/bridge/readProjectRecordFile.js";
import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { waitFor } from "../../../utils/src/internal/waitFor";
import { createLoaderPoolWorker } from "../batch/LoaderPoolWorker";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { MetroWorkspace } from "../internal/metro/internal/MetroWorkspace";
import { TestMetroRuntime } from "../internal/metro/internal/metro-runtime";
import { programRuns } from "../internal/unplugin/internal/real-native-envelope/programRuns";
import { originalPositionFor } from "../internal/unplugin/internal/source-map/originalPositionFor";
import { positionOf } from "../internal/unplugin/internal/source-map/positionOf";

/**
 * Verifies live Metro workers share a compile and observe a dependency edit.
 *
 * Compile reuse depends on options and session identity inherited by separate
 * Node processes, and output must reflect invalidation of that authority.
 *
 * 1. Prepare one fixture, one count hook and a dependency outside its walk.
 * 2. Configure the built adapter and join two independent workers.
 * 3. Start again, edit the dependency, and require an unmoved static key and new
 *    output.
 * 4. Join Metro and Turbopack through declaration, root and config changes.
 * 5. Require both residents to report the edited module's type failure and deliver
 *    the repair.
 *
 * @evidence contracts/testing.md#behavioral-verification A Node config uses the built CommonJS entry and forks actual Node workers that require its returned transformer. Output, exit and native count bytes come from the real producer and authored upstream callback.
 * @evidence contracts/testing.md#independent-expectations The fixture independently expects PLUGIN:FIRST, PLUGIN:SECOND and PLUGIN:RECOVERED. The Go producer witnesses the actual read of the dependency in its reference graph, then appends one byte per successful invocation. Missing dependency diagnostics must name the authored path.
 * @evidence contracts/testing.md#distinguishing-cases Metro workers share a generation although each has a JEST_WORKER_ID of its own, as Metro starts them (samchon/ttsc#2819), keep the static key across a restart and an external edit, deliver that edit, forward an excluded file, reject a missing dependency and deliver after restoration. The native pool distinguishes warm and excluded-file reuse from isolated declaration, root-membership and configuration changes. Authored input hashes, native counts and output remain observable through type failure and repair.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this function and awaits the fixture driver. The source-unit runner owns prepared cache-key and snapshot policy tests.
 * @evidence contracts/e2e.md#necessary-boundary Public config resolution, inherited session state, native compilation and actual worker shutdown cross Node processes. Prepared snapshots cannot certify the connection.
 * @evidence contracts/e2e.md#shared-execution Two workers share Metro's first fixture. A third consumes its edited, failed and recovered states. One separate native configuration serves Metro and Turbopack residents through the same success, failure and repair sequence. Their shared ApplyProgram counter distinguishes independent compiles.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity One owned project and session start cold. The count log sits outside the project walk. Children settle before mutation and cleanup, with unconfirmed ownership preserved on abnormal driver exit.
 * @evidence contracts/e2e.md#preserved-coverage Shared generation, authored coordinates, Turbopack dependencies, repeated declaration notification, a new root, a banner configuration edit, genuine type failure and repaired output have direct witnesses. Native cwd, aliases and other native predicate transitions keep their owners in the retained Metro batch.
 */
export async function test_e2e_metro_worker_session(): Promise<void> {
  const workspace = MetroWorkspace.open();
  let joined = true;
  const retain = (reason: string) => {
    joined = false;
    TestProject.retainTemporaryDirectory(workspace.base, reason);
    TestProject.retainSharedPluginCache(reason);
  };
  await new TestFailureLedger().run(
    async () => {
      const failures = new TestFailureLedger();
      try {
        await runWorkerSession(workspace, () =>
          retain("Metro worker retirement is unknown"),
        );
      } catch (error) {
        failures.add(error);
      }
      if (joined)
        try {
          await runJointNativeSession(workspace, retain);
        } catch (error) {
          failures.add(error);
        }
      failures.throwIfFailed(
        "Metro worker and joint native observations failed",
      );
    },
    [
      () => {
        if (joined) MetroWorkspace.close(workspace);
      },
    ],
    "Metro worker session and cleanup failed",
  );
}

async function runWorkerSession(
  workspace: MetroWorkspace.IWorkspace,
  retain: () => void,
): Promise<void> {
  const root = MetroWorkspace.enterProject(workspace);
  const external = MetroWorkspace.enterExternal(workspace);
  const helper = path.join(external, "metro-worker-helper.txt");
  fs.writeFileSync(helper, "first\n");
  const temporary = path.join(workspace.base, "session");
  fs.mkdirSync(temporary);
  const runLog = path.join(workspace.base, "native-runs.bin");
  const helperFromRoot = path.relative(root, helper).split(path.sep).join("/");
  const tsconfig = path.join(root, "tsconfig.json");
  const config = JSON.parse(fs.readFileSync(tsconfig, "utf8"));
  config.compilerOptions.plugins = [
    {
      transform: "./plugin.cjs",
      name: "read",
      operation: "read-configured-helper",
      path: helperFromRoot,
    },
    {
      transform: "./plugin.cjs",
      name: "report",
      operation: "emit-dependencies",
      dependencies: [helperFromRoot],
    },
    {
      transform: "./plugin.cjs",
      name: "prove",
      operation: "emit-graph",
      edges: { "src/main.ts": [helperFromRoot] },
    },
    {
      transform: "./plugin.cjs",
      name: "count",
      operation: "count-runs",
      runLog,
    },
  ];
  fs.writeFileSync(tsconfig, JSON.stringify(config));

  const fixture = fileURLToPath(
    new URL("../../fixtures/metro/worker-session.cjs", import.meta.url),
  );
  const result = await OwnedE2eEntry.run({
    entry: fixture,
    execArgv: [],
    args: [
      "config",
      JSON.stringify({
        root,
        helper,
        runLog,
        source: TestUnpluginProject.mainSource(root),
        configEntry: TestMetroRuntime.libPath("index", "js"),
        fingerprintEntry: TestMetroRuntime.libPath("core/fingerprint", "js"),
        upstream: TestMetroRuntime.fakeUpstreamPathOnDisk(),
        traceRuntime: E2eProcessTrace.runtimePath,
      }),
    ],
    cwd: root,
    env: {
      ...process.env,
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      TTSC_UNPLUGIN_TRANSFORM_SESSION: "",
    },
    observeRetirement: (state) => {
      if (state === "unknown") retain();
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(
    result.status,
    0,
    "the config process joined successful Metro workers",
  );
}

async function runJointNativeSession(
  workspace: MetroWorkspace.IWorkspace,
  retain: (reason: string) => void,
): Promise<void> {
  const root = path.join(workspace.base, "joint-native");
  fs.mkdirSync(root);
  const fixtures = fileURLToPath(
    new URL("../../fixtures/shared/", import.meta.url),
  );
  for (const file of [
    "loader-pool.mjs",
    "upstream.cjs",
    "plugin-lock-session.cjs",
    "compile-probe.cjs",
  ])
    fs.copyFileSync(path.join(fixtures, file), path.join(root, file));
  const compilerSource = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages/unplugin/test/fixtures/compile-probe-module/compile-probe",
  );
  const runLog = path.join(workspace.base, "joint-native-runs.bin");
  const banner =
    "@preserve Metro authored locations\nIndependent generated line";
  const initial = 'export const value = "authored-marker";\n';
  const source = path.join(root, "src/pool-routing/map.ts");
  const declaration = path.join(root, "src/pool-routing/types.d.ts");
  const originalDeclaration = "export type Observed = string;\n";
  const updatedDeclaration = "export type Observed = number;\n";
  const bannerFile = path.join(root, "banner.config.json");
  const bannerConfig = JSON.stringify({ text: banner });
  const changedBanner = JSON.stringify({
    text: "@preserve Edited Metro banner",
  });
  TestProject.writeFiles(root, {
    "package.json": '{"private":true,"type":"commonjs"}\n',
    "banner.config.json": bannerConfig,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "commonjs",
        strict: true,
        paths: {},
        types: [],
        rootDir: "src",
        plugins: [
          { transform: "@ttsc/banner", configFile: "./banner.config.json" },
          {
            transform: "./compile-probe.cjs",
            name: "metro-joint-native",
            fixtureSource: compilerSource,
            operation: "source-pipeline",
            prefix: "a:",
            suffix: ":z",
            runLog,
            reportedProgramSources: true,
            reportedDependencies: [declaration],
          },
        ],
      },
      include: ["src"],
    }),
    "passthrough/tool.ts": "export const outsideProgram: number = 1;\n",
    "src/bundle.ts":
      'export const authoredMarker = "__TTSC_NATIVE_PIPELINE__";\n',
    "src/pool-routing/map.ts": initial,
    "src/pool-routing/types.d.ts": originalDeclaration,
  });
  const modules = path.join(root, "node_modules/@ttsc");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages/banner"),
    path.join(modules, "banner"),
    "junction",
  );
  const session = path.join(workspace.base, "joint-native-session");
  const temporaryDirectory = path.join(workspace.base, "joint-native-tmp");
  const traceRoot =
    process.env.TTSC_E2E_TRACE ??
    path.join(workspace.base, "joint-native-observations");
  for (const directory of [session, temporaryDirectory, traceRoot])
    fs.mkdirSync(directory, { recursive: true });
  const options = {
    root,
    cache: TestProject.sharedPluginCache(),
    session,
    temporaryDirectory,
    traceRoot,
    metro: pathToFileURL(TestMetroRuntime.libPath("transformer", "js")).href,
    turbopack: TestUnpluginRuntime.libUrl("turbopack"),
  };
  const metro = createLoaderPoolWorker({ ...options, mode: "metro" });
  let turbopack: ReturnType<typeof createLoaderPoolWorker> | undefined;
  const failures = new TestFailureLedger();
  await failures.run(
    async () => {
      const loader = createLoaderPoolWorker({ ...options, mode: "turbopack" });
      turbopack = loader;
      const request = async (phase: string, metroResource?: string) => {
        const replies = await Promise.allSettled([
          metro.request(
            "",
            undefined,
            undefined,
            undefined,
            phase,
            metroResource,
          ),
          loader.request("", undefined, undefined, undefined, phase),
        ] as const);
        const [first, second] = replies;
        if (first.status === "rejected" && second.status === "rejected")
          throw new AggregateError(
            [first.reason, second.reason],
            `Metro and Turbopack ${phase} requests failed`,
          );
        if (first.status === "rejected") throw first.reason;
        if (second.status === "rejected") throw second.reason;
        return [first.value, second.value] as const;
      };
      const [first, second] = await request("accepted");
      assert.equal(first.error, undefined);
      assert.equal(second.error, undefined);
      const ast = first.value.ast;
      assert.equal(ast.filename, "src/bundle.ts");
      assert.deepEqual(ast.options, { projectRoot: root, platform: "ios" });
      assert.deepEqual(ast.plugins, ["authored-babel-plugin"]);
      assert.match(ast.source, /A:PLUGIN:z/);
      assert.match(ast.source, /Metro authored locations/);
      const original = positionOf(
        fs.readFileSync(path.join(root, "src/bundle.ts"), "utf8"),
        "authoredMarker",
      );
      assert.ok(ast.shifted > original.line + 1);
      assert.deepEqual(ast.program.body[0].loc.start, {
        line: original.line + 1,
        column: original.column,
      });
      assert.deepEqual(first.value.outsideProgram, {
        filename: "passthrough/tool.ts",
        source: "export const outsideProgram: number = 1;\n",
      });
      assert.notEqual(
        first.value.adapterCalls[0].pid,
        second.value.adapterCalls[0].pid,
      );
      const assertLoader = (
        value: typeof second.value,
        expected: string,
        config = bannerConfig,
      ) => {
        assert.equal(value.completions, 1);
        assert.equal(value.value, expected);
        assert.deepEqual(value.errors, []);
        assert.deepEqual(value.contextDependencies, []);
        assert.deepEqual(value.cacheability, []);
        const [projectSignal, moduleSignal] = value.dependencies;
        assert.equal(
          path.dirname(projectSignal),
          path.join(root, "node_modules/.cache/ttsc/unplugin/records"),
        );
        const recordFile = projectSignals.recordOf(projectSignal);
        assert.ok(recordFile, "the first dependency is the project's signal");
        assert.equal(
          moduleSignal,
          projectSignals.ofModule(recordFile, source),
          "the second dependency is the module's own signal",
        );
        assert.equal(value.dependencies.length, 2);
        const record = readProjectRecordFile(recordFile);
        assert.ok(record, "the delivered record must decode");
        assert.equal(record.root, root);
        assert.equal(record.tsconfig, path.join(root, "tsconfig.json"));
        assertFileProof(record, bannerFile, config);
        const marker = JSON.stringify(expected);
        const generated = positionOf(value.content, marker);
        const location = originalPositionFor(
          value.map,
          generated.line,
          generated.column,
        );
        assert.ok(location);
        assert.match(location.source, /(?:^|\/)map\.ts$/);
        const authored = fs.readFileSync(source, "utf8");
        assert.equal(
          value.map.sourcesContent[value.map.sources.indexOf(location.source)],
          authored,
        );
        assert.deepEqual(
          { line: location.line, column: location.column },
          positionOf(authored, marker),
        );
      };
      assertLoader(second.value, "authored-marker");
      assert.equal(
        programRuns(runLog),
        1,
        "the two worker PIDs share one accepted generation",
      );

      const signals: string[] = second.value.dependencies;
      const recordPath = projectSignals.recordOf(signals[0]!)!;
      const recordBytes = () => fs.readFileSync(recordPath, "utf8");
      const signalTexts = () =>
        signals.map((file) => fs.readFileSync(file, "utf8"));
      const accepted = recordBytes();
      const acceptedSignals = signalTexts();
      const beforeEdit = readProjectRecordFile(recordPath);
      assert.ok(beforeEdit, recordPath);
      assertFileProof(beforeEdit, declaration, originalDeclaration);
      const assertReused = async (phase: string) => {
        const [warmMetro, warmLoader] = await request(phase);
        assert.equal(warmMetro.error, undefined);
        assert.equal(warmLoader.error, undefined);
        assert.equal(warmMetro.value.ast.source, ast.source);
        assertLoader(warmLoader.value, "authored-marker");
        assert.deepEqual(warmLoader.value.dependencies, signals);
        assert.equal(
          recordBytes(),
          accepted,
          `${phase} should keep the record`,
        );
        assert.deepEqual(
          signalTexts(),
          acceptedSignals,
          `${phase} should move no signal`,
        );
        assert.equal(
          programRuns(runLog),
          1,
          `${phase} should reuse the Program`,
        );
      };
      await assertReused("unchanged");
      fs.writeFileSync(
        path.join(root, "passthrough/tool.ts"),
        "export const outsideProgram = 2;\n",
      );
      await assertReused("excluded-source-write");

      // Turbopack runs the module once either of its dependencies moves. The
      // record keeps the proof of the last delivery until the next one.
      const waitForMove = async (before: readonly string[], phase: string) => {
        let record: typeof beforeEdit | undefined;
        await waitFor(
          () => {
            if (signalTexts().every((text, index) => text === before[index]))
              return false;
            record = readProjectRecordFile(recordPath);
            return record !== undefined;
          },
          `no dependency of the Turbopack module signaled ${phase}`,
          { signal: AbortSignal.timeout(20_000) },
        );
        assert.ok(record, phase);
        return record;
      };

      fs.writeFileSync(declaration, updatedDeclaration);
      const firstSignal = await waitForMove(
        acceptedSignals,
        "the declaration edit",
      );
      const retrySignal = await waitForMove(
        signalTexts(),
        "the declaration retry",
      );
      for (const record of [firstSignal, retrySignal])
        assert.deepEqual(
          record.inputs[declaration],
          beforeEdit.inputs[declaration],
        );
      const [redeliveredMetro, redeliveredLoader] = await request(
        "declaration-redelivery",
      );
      assert.equal(redeliveredMetro.error, undefined);
      assert.equal(redeliveredLoader.error, undefined);
      assert.match(redeliveredMetro.value.ast.source, /A:PLUGIN:z/);
      assertLoader(redeliveredLoader.value, "authored-marker");
      assert.deepEqual(redeliveredLoader.value.dependencies, signals);
      assert.equal(fs.readFileSync(source, "utf8"), initial);
      assert.equal(programRuns(runLog), 2);
      const redelivered = recordBytes();
      const settledSignals = signalTexts();
      const afterEdit = readProjectRecordFile(recordPath);
      assert.ok(afterEdit, recordPath);
      assertFileProof(afterEdit, declaration, updatedDeclaration);
      await delay(5_000);
      assert.deepEqual(
        signalTexts(),
        settledSignals,
        "redelivery settles the signals",
      );
      assert.equal(recordBytes(), redelivered, "redelivery settles the record");

      const added = path.join(root, "src/pool-routing/added/index.ts");
      const addedSource = 'export const addedRoot = "selected";\n';
      assert.ok(
        afterEdit.membership,
        "the accepted record carries root membership",
      );
      assert.equal(Object.hasOwn(afterEdit.inputs, added), false);
      fs.mkdirSync(path.dirname(added));
      fs.writeFileSync(added, addedSource);
      const rootSignal = await waitForMove(
        settledSignals,
        "the new project root",
      );
      assert.deepEqual(rootSignal.membership, afterEdit.membership);
      const [addedMetro, addedLoader] = await request("added-project-root");
      assert.equal(addedMetro.error, undefined);
      assert.equal(addedLoader.error, undefined);
      assert.equal(
        addedMetro.value.ast.source,
        redeliveredMetro.value.ast.source,
      );
      assert.equal(addedLoader.value.content, redeliveredLoader.value.content);
      assertLoader(addedLoader.value, "authored-marker");
      assert.deepEqual(addedLoader.value.dependencies, signals);
      const rootSignals = signalTexts();
      const afterRoot = readProjectRecordFile(recordPath);
      assert.ok(
        afterRoot?.membership,
        "the next record carries root membership",
      );
      assert.notEqual(afterRoot.membership.digest, afterEdit.membership.digest);
      assert.ok(afterRoot.membership.directories.includes(path.dirname(added)));
      assertFileProof(afterRoot, added, addedSource);
      assert.equal(programRuns(runLog), 3, "one Program admits the new root");

      fs.writeFileSync(bannerFile, changedBanner);
      const configSignal = await waitForMove(
        rootSignals,
        "the banner configuration edit",
      );
      assertFileProof(configSignal, bannerFile, bannerConfig);
      const [editedMetro, editedLoader] = await request("edited-banner-config");
      assert.equal(editedMetro.error, undefined);
      assert.equal(editedLoader.error, undefined);
      for (const emitted of [
        editedMetro.value.ast.source,
        editedLoader.value.content,
      ]) {
        assert.match(emitted, /Edited Metro banner/);
        assert.doesNotMatch(emitted, /Metro authored locations/);
      }
      assertLoader(editedLoader.value, "authored-marker", changedBanner);
      assert.deepEqual(editedLoader.value.dependencies, signals);
      const afterConfig = readProjectRecordFile(recordPath);
      assert.ok(afterConfig, recordPath);
      assert.deepEqual(afterConfig.membership, afterRoot.membership);
      assert.equal(
        programRuns(runLog),
        4,
        "one Program admits the changed banner",
      );

      fs.writeFileSync(
        source,
        initial + 'export const broken: number = "not-a-number";\n',
      );
      // The probe declares the dependencies of src/bundle.ts complete without
      // the edited module, so declared completeness lets Metro reuse that
      // bundle. Metro delivers the edited module itself after an edit, and
      // that delivery must report the failure.
      for (const phase of ["type-error", "failed-replay"]) {
        const [rejectedMetro, rejectedLoader] = await request(phase, source);
        assert.match(rejectedMetro.error ?? "", /TS2322|not assignable/);
        assert.match(rejectedLoader.error ?? "", /TS2322|not assignable/);
        assert.equal(rejectedMetro.adapterCalls?.[0]?.outcome, "threw");
        assert.equal(rejectedLoader.callbackObservation?.completions, 1);
        assert.equal(rejectedLoader.callbackObservation?.errors.length, 1);
        assert.match(
          rejectedLoader.callbackObservation?.errors[0] ?? "",
          /TS2322|not assignable/,
        );
      }
      const beforeRepair = programRuns(runLog);
      fs.writeFileSync(source, 'export const value = "authored-repair";\n');
      const [repairedMetro, repairedLoader] = await request("repair");
      assert.equal(repairedMetro.error, undefined);
      assert.equal(repairedLoader.error, undefined);
      assert.match(repairedMetro.value.ast.source, /A:PLUGIN:z/);
      assertLoader(repairedLoader.value, "authored-repair", changedBanner);
      assert.equal(programRuns(runLog), beforeRepair + 1);
    },
    [
      () => metro.close(),
      async () => {
        await turbopack?.close();
      },
      () => {
        if (!metro.joined || (turbopack !== undefined && !turbopack.joined))
          retain("Metro/Turbopack resident close is unqualified");
      },
    ],
    "Metro and Turbopack native session failed",
  );
}

/** Compare the record's observed bytes with independently authored bytes. */
function assertFileProof(
  record: NonNullable<ReturnType<typeof readProjectRecordFile>>,
  file: string,
  contents: string,
): void {
  const evidence = record.inputs[file];
  assert.ok(evidence, `Missing proof for ${file}`);
  assert.equal(evidence.missing, false, file);
  const expected = createHash("sha256").update(contents).digest("hex");
  const state = evidence.state;
  assert.ok(state, `Missing byte state for ${file}`);
  if (state.codec === "predicates") {
    assert.deepEqual(
      state.observation.readFile,
      { ok: true, hash: expected },
      file,
    );
  } else {
    assert.ok(state.codec === "host" || state.codec === "graph", file);
    assert.equal(state.hash, expected, file);
  }
}
