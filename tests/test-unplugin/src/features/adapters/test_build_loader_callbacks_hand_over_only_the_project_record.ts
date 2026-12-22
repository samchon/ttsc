import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  resolveConfiguredHostRoot,
  selectBuildHostRoot,
} from "../../../../../packages/unplugin/src/core/bridge/buildHostRoot";
import { createBuildWatchFile } from "../../../../../packages/unplugin/src/core/bridge/createBuildWatchFile";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { registerProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { sharedBuildTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/sharedBuildTransformCache";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { unplugin } from "../../../../../packages/unplugin/src/core/unplugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies build loader callbacks receive the project's and the module's signal
 * alone, and a host that names no module the project record alone.
 *
 * Actual raw adapter transform callbacks consume a literal already-observed
 * generation from the public shared cache. No producer, compiler or loader host
 * is substituted, and the expected output is authored consumer data.
 *
 * 1. Deliver one observed generation through both raw compiler callbacks and
 *    capture their two signal dependencies.
 * 2. Close the captured session and deliver again, preserving the generation,
 *    record bytes and dependency channels until compiler shutdown.
 * 3. Contrast loader, Farm and fallback channels, callback errors and a linked
 *    configured root's stable record spelling.
 *
 * @evidence contracts/testing.md#behavioral-verification Real webpack/Rspack raw transform callbacks serve the exact cached output, retain its promise and hand the project's and the module's signal to addDependency on first delivery and repeated delivery after the captured watchClose callback; addMissingDependency/addContextDependency receive nothing. The record carries native config/declaration bytes, an absent candidate predicate, the realized directory's graph-kind hash and physical target, and project membership. Actual compilerGraphInputProofFailures separately replays the rich empty-directory listing and checks its agreement with that legacy proof. Actual createBuildWatchFile separately routes Farm module/input pairs, webpack/Rspack input-only loader dependencies and generic fallback calls with original receivers and exact callback errors. A native configured-root link over a physical module connects hostToolDirectory/projectRecordFile, actual notifyWatchInputs record persistence and registerProjectRecord to the Farm channel without a Farm private cache. Actual resolveConfiguredHostRoot/selectBuildHostRoot fix empty, relative and absolute configured spellings at config-time while omitted roots read current cwd, composing the selected native alias into that persisted record.
 * @evidence contracts/testing.md#independent-expectations Two signal dependencies rather than the record or the individual source/config paths follow the build-host handoff contract. Exact literal output, promise identity, empty alternate channels and independently present native input keys distinguish wrong handoff or loss of caching. Node SHA-256 independently supplies the declaration hash and the fixed directory-kind marker hash; native stat/readdir/realpath establish the empty directory input. The absent candidate retains its exact negative predicate, while the realized directory retains its admitted graph hash/physical target rather than an unretained predicate carrier. Record bytes stay identical across repeated handoff. Authored exact module/input strings and callback ledgers independently fix channel arguments. A native-context getter counted once and distinct selected/replacement loader objects distinguish factory selection from per-call method lookup; Error identity and context identity are independent literals. Native lstat/realpath independently establish the configured-root alias; Node SHA-256 of the lexical linked config determines its expected record filename, while persisted selected-config spelling/input key and exact physical target distinguish relocation or canonicalization. Two independently existing native cwd roots separate config-time anchoring from invocation-time fallback, and exact prior cwd is restored synchronously in finally.
 * @evidence contracts/testing.md#distinguishing-cases Both raw compiler callback families use a nonwatching context with the same settled input; each is isolated by its native fixture/options key. Additional factory rows contrast present loader versus absent native/absent loader fallback, Farm two-argument association versus loader/generic input-only calls, repeated registration, retained loader selection, changed methods and error propagation. The linked configured-root row distinguishes physical module spelling from lexical config/record spelling and repeats the same persisted handoff without changing bytes. Undefined differs from an explicit empty root; relative and absolute native alias selections stay fixed when cwd moves while an omitted root follows it. Real watching streams, automatic Farm wrapper-root selection and installed host cache invalidation remain external boundaries.
 * @evidence contracts/testing.md#execution-ownership This source unit calls unplugin.raw transform, captured watchClose and shutdown callbacks in process over public consumer cache input. It restores cwd and resets both cache owners in finally; no Go peer, binary, build, watcher or native framework process is used. The factory rows use authored native-context callback shapes with unrelated compiler fields opaque; they exercise the actual production-used channel operation, not installed webpack/Rspack/Farm/Rollup hosts. They do not certify TP/Bun loaders, registration assembly, project-record bridge lifetime or native watch receipt. The linked-root row creates and removes one native alias in finally and uses actual record creation/handoff operations with no bridge, native backend or compiler. It does not certify that a Farm transform wrapper automatically chose that configured root.
 */
export async function test_build_loader_callbacks_hand_over_only_the_project_record(): Promise<void> {
  const assertDelivery = async (
    framework: "rspack" | "webpack",
  ): Promise<void> => {
    const fixture = createCachedDeliveryUnitFixture();
    const root = path.dirname(path.dirname(fixture.file));
    const config = path.join(root, "tsconfig.json");
    const declaration = path.join(root, "node_modules", "typed", "index.d.ts");
    const candidate = path.join(
      root,
      "node_modules",
      "typed",
      "preferred.d.ts",
    );
    const listed = path.join(root, "node_modules", "@types", "empty");
    fs.mkdirSync(path.dirname(declaration), { recursive: true });
    fs.mkdirSync(listed, { recursive: true });
    fs.writeFileSync(
      declaration,
      "export interface Shared { value: number }\n",
    );
    assert.equal(fs.existsSync(candidate), false);
    assert.equal(fs.statSync(listed).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(listed), []);
    const digest = (file: string) =>
      createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const declarationHash = digest(declaration);
    const directoryHash = createHash("sha256")
      .update("ttsc:host-input:directory\0")
      .digest("hex");
    const result = {
      ...fixture.good.result,
      graph: {
        edges: { "src/main.ts": ["node_modules/typed/index.d.ts"] },
        globals: ["node_modules/@types/empty"],
        configs: [],
        candidates: { "src/main.ts": ["node_modules/typed/preferred.d.ts"] },
        resolutionInputs: ["node_modules/@types/empty"],
        inputHashes: {
          "src/main.ts": digest(fixture.file),
          "node_modules/typed/index.d.ts": declarationHash,
          "node_modules/@types/empty": directoryHash,
        },
        inputRealpaths: {
          "src/main.ts": fs.realpathSync.native(fixture.file),
          "node_modules/typed/index.d.ts": fs.realpathSync.native(declaration),
          "node_modules/@types/empty": fs.realpathSync.native(listed),
        },
        inputObservations: {
          "node_modules/typed/preferred.d.ts": { fileExists: false },
          "node_modules/@types/empty": {
            stat: "directory" as const,
            accessibleEntries: { directories: [], files: [] },
            realpath: {
              ok: true as const,
              path: fs.realpathSync.native(listed),
            },
          },
        },
      },
      hostInputs: [config],
      hostInputHashes: { [config]: digest(config) },
      hostInputRealpaths: { [config]: fs.realpathSync.native(config) },
    };
    const observed = { ...fixture.good, result };
    const state = envelopeDerivation(observed);
    const snapshot = collectProjectInputSnapshot(
      root,
      state.identityContext,
      DEFAULT_FILESYSTEM_OPERATIONS,
      undefined,
      { policy: observed.membershipPolicy },
    );
    assert.equal(snapshot.complete, true);
    observed.inputHashes = snapshot.hashes;
    observed.projectDirectories = snapshot.projectDirectories;
    assert.deepEqual(
      compilerGraphInputProofFailures(observed).entries,
      [],
      "native empty-directory predicates and the graph kind proof must agree",
    );
    const externalPaths = selectExternalInputPaths({
      projectRoot: root,
      result,
      membershipPolicy: observed.membershipPolicy,
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
    });
    const external = captureExternalInputSnapshot(
      observed,
      externalPaths,
      undefined,
    );
    assert.equal(external.complete, true);
    observed.externalInputPaths = externalPaths;
    observed.externalInputHashes = external.hashes;
    observed.externalInputRealpaths = external.realpaths;
    observed.externalInputObservations = external.observations;
    const universal = captureUniversalHostInputValidation(
      observed,
      fixture.file,
      {},
    );
    assert.ok(universal.validation);
    observed.hostInputValidation = universal.validation;
    const previous = process.cwd();
    const raw = unplugin.raw(fixture.options, {
      framework,
      [framework]: { compiler: {} },
    } as never);
    const shared = sharedBuildTransformCache(JSON.stringify(fixture.options));
    const generation = Promise.resolve(observed);
    shared.cache.set(fixture.key, generation);
    const dependencies: string[] = [];
    const missing: string[] = [];
    const directories: string[] = [];
    let watchClose: (() => void) | undefined;
    let shutdown: (() => void) | undefined;
    const compiler = {
      watchMode: false,
      options: { module: { rules: [] } },
      hooks: {
        done: { tap: () => undefined },
        watchClose: {
          tap: (_name: string, callback: () => void) => {
            watchClose = callback;
          },
        },
        shutdown: {
          tap: (_name: string, callback: () => void) => {
            shutdown = callback;
          },
        },
      },
    };
    const register = raw[framework];
    assert.equal(typeof register, "function");
    (register as (compiler: unknown) => void)(compiler);
    const context = {
      addWatchFile: () =>
        assert.fail("build loader must use its module dependency channel"),
      getNativeBuildContext: () => ({
        framework,
        compiler,
        loaderContext: {
          addDependency: (file: string) => dependencies.push(file),
          addMissingDependency: (file: string) => missing.push(file),
          addContextDependency: (file: string) => directories.push(file),
        },
      }),
    };
    try {
      process.chdir(root);
      const transform = raw.transform as (
        this: unknown,
        source: string,
        id: string,
      ) => Promise<{ code: string } | undefined>;
      const output = await transform.call(
        context,
        fixture.source,
        fixture.file,
      );
      assert.equal(output?.code, fixture.code);
      assert.equal(shared.cache.get(fixture.key), generation);
      // A host without a configured root runs in the current directory, which
      // macOS spells without the link its temporary directory lies behind.
      const recordFile = projectRecordFile(
        hostToolDirectory(process.cwd()),
        config,
      );
      const signals = [
        projectSignals.ofProject(recordFile),
        projectSignals.ofModule(recordFile, fixture.file),
      ];
      assert.deepEqual(dependencies, signals);
      assert.deepEqual(missing, []);
      assert.deepEqual(directories, []);
      const record = readProjectRecordFile(recordFile);
      assert.ok(record);
      assert.equal(record.root, root);
      assert.equal(record.tsconfig, path.join(root, "tsconfig.json"));
      assert.ok(
        Object.prototype.hasOwnProperty.call(
          record.inputs,
          path.join(root, "tsconfig.json"),
        ),
      );
      assert.deepEqual(record.inputs[declaration]!.state, {
        codec: "graph",
        hash: declarationHash,
        realpath: fs.realpathSync.native(declaration),
      });
      assert.equal(record.inputs[candidate]!.missing, true);
      assert.deepEqual(record.inputs[candidate]!.state, {
        codec: "predicates",
        observation: { fileExists: false },
      });
      assert.deepEqual(record.inputs[listed]!.state, {
        codec: "graph",
        hash: directoryHash,
        realpath: fs.realpathSync.native(listed),
      });
      assert.ok(record.membership);
      assert.ok(record.membership.directories.includes(root));
      const bytes = () =>
        [recordFile, ...signals].map((file) => fs.readFileSync(file, "utf8"));
      const handedBytes = bytes();
      assert.equal(typeof watchClose, "function");
      watchClose!();
      assert.equal(
        (await transform.call(context, fixture.source, fixture.file))?.code,
        fixture.code,
      );
      assert.deepEqual(dependencies, [...signals, ...signals]);
      assert.deepEqual(missing, []);
      assert.deepEqual(directories, []);
      assert.equal(shared.cache.get(fixture.key), generation);
      assert.deepEqual(bytes(), handedBytes);
    } finally {
      process.chdir(previous);
      resetTtscTransformCache(shared.cache);
      shutdown?.();
      fixture.dispose();
    }
  };
  const assertLoader = (framework: "rspack" | "webpack"): void => {
    const calls: [string, string][] = [];
    const loader = {
      addDependency: function (this: unknown, file: string): void {
        assert.equal(this, loader);
        calls.push(["original", file]);
      },
      addMissingDependency: () =>
        assert.fail("missing channel is not module registration"),
      addContextDependency: () =>
        assert.fail("directory channel is not module registration"),
    };
    let currentLoader = loader;
    let loaderLookups = 0;
    const native = {
      framework,
      compiler: {},
      compilation: {},
      get loaderContext() {
        loaderLookups++;
        return currentLoader;
      },
    };
    const context = {
      addWatchFile: () => assert.fail("present loader must own registration"),
    };
    const selected = createBuildWatchFile(
      context,
      native as unknown as Parameters<typeof createBuildWatchFile>[1],
      delivered,
    );
    assert.equal(selected.loaderContext, loader);
    assert.equal(loaderLookups, 1);
    selected.addWatchFile(input);
    currentLoader = {
      ...loader,
      addDependency: () =>
        assert.fail("factory must retain its selected loader"),
    };
    selected.addWatchFile(input);
    loader.addDependency = function (this: unknown, file: string): void {
      assert.equal(this, loader);
      calls.push(["changed-method", file]);
    };
    selected.addWatchFile(input);
    assert.deepEqual(calls, [
      ["original", input],
      ["original", input],
      ["changed-method", input],
    ]);
    const failure = new Error(framework + " registration failure");
    loader.addDependency = () => {
      throw failure;
    };
    assert.throws(
      () => selected.addWatchFile(input),
      (error) => error === failure,
    );
    assert.equal(
      loaderLookups,
      1,
      "registration does not reselect the loader context",
    );
  };
  const assertFallback = (
    framework: "rollup-fallback" | "rspack" | "webpack",
  ): void => {
    const calls: string[] = [];
    const context = {
      addWatchFile: function (this: unknown, file: string): void {
        assert.equal(this, context);
        calls.push(file);
      },
    };
    const native =
      framework === "rollup-fallback"
        ? undefined
        : {
            framework,
            compiler: {},
            compilation: {},
            loaderContext: undefined,
          };
    const fallback = createBuildWatchFile(
      context,
      native as unknown as Parameters<typeof createBuildWatchFile>[1],
      delivered,
    );
    assert.equal(fallback.loaderContext, undefined);
    fallback.addWatchFile(input);
    fallback.addWatchFile(input);
    assert.deepEqual(calls, [input, input]);
    const failure = new Error(framework + " fallback failure");
    context.addWatchFile = function (this: unknown): void {
      assert.equal(this, context);
      throw failure;
    };
    assert.throws(
      () => fallback.addWatchFile(input),
      (error) => error === failure,
    );
  };
  const ledger = new TestFailureLedger();
  for (const framework of ["webpack", "rspack"] as const) {
    await ledger.rowAsync(`${framework}, a delivery`, () =>
      assertDelivery(framework),
    );
    ledger.row(`${framework}, its loader`, () => assertLoader(framework));
  }
  for (const framework of ["rollup-fallback", "webpack", "rspack"] as const)
    ledger.row(`${framework}, no loader`, () => assertFallback(framework));
  ledger.row("Farm", assertFarmChannel);
  ledger.row("a linked root", assertLinkedRoot);
  ledger.throwIfFailed("a host was handed other files");
}

const delivered = path.resolve("/authored/build/source.ts");
const input = path.resolve("/authored/build/record.json");

/** Farm relates each file to the module that was delivered. */
function assertFarmChannel(): void {
  const farmCalls: [string, string][] = [];
  const farmContext = {
    addWatchFile: function (
      this: unknown,
      file: string,
      watched: string,
    ): void {
      assert.equal(this, farmContext);
      farmCalls.push([file, watched]);
    },
  };
  const farmNative = { framework: "farm" as const, context: farmContext };
  const farm = createBuildWatchFile(
    { addWatchFile: () => assert.fail("Farm must associate its module") },
    farmNative as unknown as Parameters<typeof createBuildWatchFile>[1],
    delivered,
  );
  assert.equal(farm.loaderContext, undefined);
  farm.addWatchFile(input);
  assert.deepEqual(farmCalls, [[delivered, input]]);
  const farmFailure = new Error("Farm registration failure");
  farmNative.context = {
    addWatchFile: function (this: unknown): void {
      assert.equal(this, farmNative.context);
      throw farmFailure;
    },
  };
  assert.throws(
    () => farm.addWatchFile(input),
    (error) => error === farmFailure,
  );
}

/** A record keeps the spelling of the root its host was configured with. */
function assertLinkedRoot(): void {
  const linkedFixture = createCachedDeliveryUnitFixture();
  const physicalRoot = fs.realpathSync.native(
    path.dirname(path.dirname(linkedFixture.file)),
  );
  const aliasParent = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-farm-record-alias-"),
  );
  const configuredRoot = path.join(aliasParent, "configured-root");
  const linkedConfig = path.join(configuredRoot, "tsconfig.json");
  try {
    fs.symlinkSync(
      physicalRoot,
      configuredRoot,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.equal(fs.lstatSync(configuredRoot).isSymbolicLink(), true);
    assert.equal(fs.realpathSync.native(configuredRoot), physicalRoot);
    assert.equal(
      fs.realpathSync.native(linkedConfig),
      fs.realpathSync.native(path.join(physicalRoot, "tsconfig.json")),
    );
    const priorCwd = process.cwd();
    let selectedRoot = configuredRoot;
    try {
      process.chdir(aliasParent);
      assert.equal(resolveConfiguredHostRoot(undefined), undefined);
      const emptyRoot = resolveConfiguredHostRoot("");
      assert.equal(emptyRoot, aliasParent);
      assert.equal(resolveConfiguredHostRoot("."), aliasParent);
      const resolved = resolveConfiguredHostRoot("configured-root");
      assert.equal(resolved, configuredRoot);
      assert.equal(resolveConfiguredHostRoot(configuredRoot), configuredRoot);
      assert.equal(selectBuildHostRoot(undefined), aliasParent);
      assert.equal(selectBuildHostRoot(resolved), configuredRoot);
      process.chdir(physicalRoot);
      assert.equal(
        selectBuildHostRoot(undefined),
        physicalRoot,
        "unset root observes the invocation's current cwd",
      );
      assert.equal(
        selectBuildHostRoot(emptyRoot),
        aliasParent,
        "an explicit empty root is fixed at configuration time",
      );
      assert.equal(
        selectBuildHostRoot(resolved),
        configuredRoot,
        "configured root was fixed before the cwd moved",
      );
      assert.notEqual(
        selectBuildHostRoot(resolved),
        physicalRoot,
        "native alias spelling is not canonicalized",
      );
      selectedRoot = selectBuildHostRoot(resolved);
    } finally {
      process.chdir(priorCwd);
    }
    assert.equal(process.cwd(), priorCwd);
    const result = {
      ...linkedFixture.good.result,
      hostInputs: [linkedConfig],
      hostInputHashes: {
        [linkedConfig]: createHash("sha256")
          .update(fs.readFileSync(linkedConfig))
          .digest("hex"),
      },
      hostInputRealpaths: {
        [linkedConfig]: fs.realpathSync.native(linkedConfig),
      },
    };
    const cached = {
      ...observeValidationUnitGeneration(physicalRoot, result),
      tsconfig: linkedConfig,
      membershipPolicy: readProjectMembershipPolicy(linkedConfig),
    };
    const tool = hostToolDirectory(selectedRoot);
    assert.equal(
      tool,
      path.join(configuredRoot, "node_modules", ".cache", "ttsc", "unplugin"),
    );
    const expectedRecord = path.join(
      configuredRoot,
      "node_modules",
      ".cache",
      "ttsc",
      "unplugin",
      "records",
      createHash("sha256")
        .update(path.resolve(linkedConfig))
        .digest("hex")
        .slice(0, 32) + ".json",
    );
    assert.equal(projectRecordFile(tool, linkedConfig), expectedRecord);
    const calls: [string, string][] = [];
    const context = {
      addWatchFile: function (
        this: unknown,
        file: string,
        watched: string,
      ): void {
        assert.equal(this, context);
        calls.push([file, watched]);
      },
    };
    const channel = createBuildWatchFile(
      {
        addWatchFile: () =>
          assert.fail("Farm's module channel owns this record"),
      },
      { framework: "farm", context } as unknown as Parameters<
        typeof createBuildWatchFile
      >[1],
      linkedFixture.file,
    );
    const handoff = () =>
      notifyWatchInputs(
        {
          project: {
            toolDirectory: tool,
            watching: false,
            register: (registration) =>
              registerProjectRecord({
                addWatchFile: channel.addWatchFile,
                registration,
              }),
          },
        },
        cached,
        linkedFixture.file,
        {
          consulted: [],
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          tsconfig: linkedConfig,
        },
      );
    handoff();
    assert.deepEqual(calls, [[linkedFixture.file, expectedRecord]]);
    const written = readProjectRecordFile(expectedRecord);
    assert.ok(written);
    assert.equal(written.tsconfig, linkedConfig);
    assert.ok(
      Object.prototype.hasOwnProperty.call(written.inputs, linkedConfig),
    );
    assert.equal(
      path.relative(configuredRoot, expectedRecord).split(path.sep)[0],
      "node_modules",
    );
    assert.equal(
      fs.realpathSync.native(expectedRecord),
      path.join(
        physicalRoot,
        "node_modules",
        ".cache",
        "ttsc",
        "unplugin",
        "records",
        path.basename(expectedRecord),
      ),
    );
    const bytes = fs.readFileSync(expectedRecord);
    handoff();
    assert.deepEqual(calls, [
      [linkedFixture.file, expectedRecord],
      [linkedFixture.file, expectedRecord],
    ]);
    assert.deepEqual(fs.readFileSync(expectedRecord), bytes);
  } finally {
    fs.rmSync(configuredRoot, { recursive: true, force: true });
    fs.rmSync(aliasParent, { recursive: true, force: true });
    linkedFixture.dispose();
  }
}
