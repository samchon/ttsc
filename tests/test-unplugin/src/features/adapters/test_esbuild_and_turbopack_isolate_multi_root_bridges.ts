import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { createEsbuildOptions } from "../../../../../packages/unplugin/src/core/esbuild/createEsbuildOptions";
import { isTransformTarget } from "../../../../../packages/unplugin/src/core/isTransformTarget";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Turbopack watch state and esbuild contexts isolate watch bridges and
 * record refreshes across distinct monorepo roots, deduplicate equivalent root
 * spellings, and guard in-flight esbuild loads against mid-load disposal.
 *
 * A single Turbopack worker or shared esbuild plugin instance can serve modules
 * across multiple package roots. Sharing one bridge or one arguments-identity
 * flag across roots anchored later packages on the first package's root,
 * skipped persisted-record refreshes for sibling roots, suppressed retries
 * after a failed refresh, and kept an earlier esbuild context's bridge alive
 * until an unrelated sibling context disposed. Conversely, keying Turbopack
 * state by lexical strings duplicated bridges for symlinked or case-equivalent
 * spellings of one root, and `onDispose` firing during an in-flight esbuild
 * `onLoad` cleared `bridge` before `register` ran.
 *
 * 1. Prepare watching Turbopack deliveries for two distinct package roots with the
 *    same compiler arguments and assert each opens its own bridge and refreshes
 *    its own tool directory; verify repeat deliveries and
 *    symlink/case-equivalent spellings reuse them without re-opening bridges or
 *    re-refreshing, while changed arguments re-refresh.
 * 2. Inject a one-time refresh failure in both watching and one-shot modes and
 *    verify the next delivery retries refreshing instead of treating the failed
 *    attempt as complete; verify one-shot symlink spellings also deduplicate.
 * 3. Share one `createEsbuildOptions` plugin across two contexts with distinct
 *    `absWorkingDir` roots plus an unstarted third context; assert each active
 *    context opens its own root-anchored bridge and closes it independently on
 *    `onDispose`.
 * 4. Dispose an esbuild context while its `onLoad` is in-flight before `register`
 *    runs, and assert the load neither throws nor registers into the closed
 *    bridge (or into a replacement bridge after restart) while still retaining
 *    the record path in `watchFiles`.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls createTurbopackWatchState and createEsbuildOptions with injected bridge/refresh/transform observers across real temporary multi-package and symlinked fixtures, asserting per-root bridge isolation, physical-identity deduplication, refresh retries, independent disposal and safe mid-load disposal.
 * @evidence contracts/testing.md#independent-expectations Literal package root paths, symlink/case aliases, refresh counts, error injections, registration counts, watchFiles lists and close counts independently specify multi-root isolation, deduplication, retry and disposal-race expectations without reading production internals.
 * @evidence contracts/testing.md#distinguishing-cases Distinct roots with equal arguments contrast with repeated same-root and symlink/case-equivalent deliveries, changed arguments, transient refresh failures in watching vs one-shot modes, overlapping esbuild contexts, an unstarted context disposal, normal registration vs mid-load disposal with no replacement bridge, and mid-load disposal followed by a restarted replacement bridge.
 * @evidence contracts/testing.md#execution-ownership In-process source unit using injected HostWatchBridge and transform doubles over temporary source files and directory links; no native watcher, compiler binary, esbuild binary or Next.js server runs.
 */
export async function test_esbuild_and_turbopack_isolate_multi_root_bridges(): Promise<void> {
  const ledger = new TestFailureLedger();
  ledger.row("roots of one Turbopack worker", assertTurbopackRoots);
  await ledger.rowAsync("contexts of one esbuild plugin", assertContexts);
  await ledger.rowAsync("a disposal during a load", assertDisposalDuringLoad);
  ledger.throwIfFailed("a watch bridge did not follow its owner");
}

/** Two packages below one root. */
function authorPackages() {
  const root = TestProject.createProject({
    "packages/pkg-a/src/a.ts": "export const a = 1;\n",
    "packages/pkg-b/src/b.ts": "export const b = 2;\n",
  });
  const rootA = path.join(root, "packages", "pkg-a");
  const rootB = path.join(root, "packages", "pkg-b");
  return { root, rootA, rootB };
}

/** A bridge that counts its calls. */
function makeBridge(label: string) {
  let seq = 0;
  let closed = 0;
  let registers = 0;
  const instance: HostWatchBridge = {
    begin: () => ++seq,
    changed: () => undefined,
    close: async () => {
      closed += 1;
    },
    compiled: () => undefined,
    owes: () => false,
    register: () => {
      registers += 1;
      return undefined;
    },
  };
  return {
    label,
    instance,
    get begins() {
      return seq;
    },
    get closes() {
      return closed;
    },
    get registers() {
      return registers;
    },
  };
}

/** What esbuild does with the plugin in one of its contexts. */
function openContext(
  plugin: ReturnType<typeof createEsbuildOptions>,
  absWorkingDir: string,
) {
  type Loaded = { errors?: unknown[]; watchFiles?: string[] };
  type OnLoad = (args: { path: string }) => Promise<Loaded | undefined>;
  let onStart: (() => void) | undefined;
  let onDispose: (() => void) | undefined;
  let onLoad: OnLoad | undefined;
  plugin.esbuild!.setup!({
    initialOptions: { absWorkingDir },
    onStart: (callback: () => void) => void (onStart = callback),
    onDispose: (callback: () => void) => void (onDispose = callback),
    onLoad: (_options: unknown, callback: OnLoad) => void (onLoad = callback),
  } as never);
  return {
    start: () => onStart!(),
    dispose: () => onDispose!(),
    load: (file: string) => onLoad!({ path: file }),
  };
}

/** Each root has its own bridge and refresh, whatever spelling names it. */
function assertTurbopackRoots(): void {
  const { root, rootA, rootB } = authorPackages();
  const toolA = path.join(rootA, "node_modules", ".cache", "ttsc");
  const toolB = path.join(rootB, "node_modules", ".cache", "ttsc");

  // 1. Turbopack watching state isolates bridges and refreshes per root.
  const openedTurboRoots: string[] = [];
  const turboBridges = new Map<string, ReturnType<typeof makeBridge>>();
  const turboRefreshes: {
    toolDirectory: string;
    bridge: HostWatchBridge | undefined;
    compilerArguments: string;
  }[] = [];
  let failOnceFor: string | undefined;
  const watchState = createTurbopackWatchState({
    openBridge: (projectRoot) => {
      openedTurboRoots.push(projectRoot);
      const created = makeBridge(projectRoot);
      turboBridges.set(projectRoot, created);
      return created.instance;
    },
    refreshRecords: (toolDirectory, bridge, compilerArguments) => {
      turboRefreshes.push({ toolDirectory, bridge, compilerArguments });
      if (failOnceFor === toolDirectory) {
        failOnceFor = undefined;
        throw new Error("transient refresh error");
      }
    },
  });

  const firstA = watchState.prepare({
    projectRoot: rootA,
    toolDirectory: toolA,
    compilerArguments: "args-v1",
    watching: true,
    canWatch: true,
  });
  const firstB = watchState.prepare({
    projectRoot: rootB,
    toolDirectory: toolB,
    compilerArguments: "args-v1",
    watching: true,
    canWatch: true,
  });
  assert.deepEqual(openedTurboRoots, [
    path.resolve(rootA),
    path.resolve(rootB),
  ]);
  assert.notEqual(
    firstA.bridge,
    firstB.bridge,
    "distinct Turbopack roots must not share one bridge",
  );
  assert.equal(firstA.startedAt, 1);
  assert.equal(firstB.startedAt, 1);
  assert.equal(
    turboRefreshes.length,
    2,
    "both distinct roots must refresh their tool directories even when compilerArguments match",
  );
  assert.equal(turboRefreshes[0]!.bridge, firstA.bridge);
  assert.equal(turboRefreshes[1]!.bridge, firstB.bridge);

  // Repeat delivery for rootA with same arguments reuses bridge without re-refreshing.
  const secondA = watchState.prepare({
    projectRoot: rootA,
    toolDirectory: toolA,
    compilerArguments: "args-v1",
    watching: true,
    canWatch: true,
  });
  assert.equal(secondA.bridge, firstA.bridge);
  assert.equal(secondA.startedAt, 2);
  assert.equal(turboRefreshes.length, 2);

  // Symlink/junction and case-equivalent spellings of rootA must deduplicate to the same bridge and refresh entry.
  const linkType = process.platform === "win32" ? "junction" : "dir";
  const rootALink = path.join(root, "packages", "pkg-a-link");
  const rootBLink = path.join(root, "packages", "pkg-b-link");
  fs.symlinkSync(rootA, rootALink, linkType);
  fs.symlinkSync(rootB, rootBLink, linkType);
  const linkedA = watchState.prepare({
    projectRoot: rootALink,
    toolDirectory: path.join(rootALink, "node_modules", ".cache", "ttsc"),
    compilerArguments: "args-v1",
    watching: true,
    canWatch: true,
  });
  assert.equal(
    linkedA.bridge,
    firstA.bridge,
    "symlinked root spelling must reuse the physical root's existing bridge",
  );
  assert.equal(linkedA.startedAt, 3);
  assert.equal(
    openedTurboRoots.length,
    2,
    "symlinked root spelling must not open a duplicate bridge",
  );
  assert.equal(
    turboRefreshes.length,
    2,
    "symlinked toolDirectory spelling must not trigger a duplicate refresh",
  );
  const rootAUpper = path.join(root, "packages", "PKG-A");
  if (fs.existsSync(rootAUpper)) {
    const upperA = watchState.prepare({
      projectRoot: rootAUpper,
      toolDirectory: path.join(rootAUpper, "node_modules", ".cache", "ttsc"),
      compilerArguments: "args-v1",
      watching: true,
      canWatch: true,
    });
    assert.equal(
      upperA.bridge,
      firstA.bridge,
      "case-equivalent root spelling on a case-insensitive directory must reuse the existing bridge",
    );
    assert.equal(openedTurboRoots.length, 2);
    assert.equal(turboRefreshes.length, 2);
  }

  // 2. Failed refresh in watching mode must retry on the next delivery.
  failOnceFor = path.resolve(toolA);
  assert.throws(
    () =>
      watchState.prepare({
        projectRoot: rootA,
        toolDirectory: toolA,
        compilerArguments: "args-v2",
        watching: true,
        canWatch: true,
      }),
    /transient refresh error/,
  );
  assert.equal(turboRefreshes.length, 3);
  watchState.prepare({
    projectRoot: rootA,
    toolDirectory: toolA,
    compilerArguments: "args-v2",
    watching: true,
    canWatch: true,
  });
  assert.equal(
    turboRefreshes.length,
    4,
    "a failed watching refresh must not suppress retrying on the next delivery",
  );

  // Failed refresh in one-shot mode must also retry.
  failOnceFor = path.resolve(toolB);
  assert.throws(
    () =>
      watchState.prepare({
        projectRoot: rootB,
        toolDirectory: toolB,
        compilerArguments: "args-v1",
        watching: false,
        canWatch: false,
      }),
    /transient refresh error/,
  );
  const oneShotB = watchState.prepare({
    projectRoot: rootB,
    toolDirectory: toolB,
    compilerArguments: "args-v1",
    watching: false,
    canWatch: false,
  });
  assert.equal(oneShotB.bridge, undefined);
  assert.equal(
    turboRefreshes.length,
    6,
    "a failed one-shot refresh must not suppress retrying on the next delivery",
  );
  // One-shot symlink spelling of rootB/toolB must reuse the completed refresh entry.
  watchState.prepare({
    projectRoot: rootBLink,
    toolDirectory: path.join(rootBLink, "node_modules", ".cache", "ttsc"),
    compilerArguments: "args-v1",
    watching: false,
    canWatch: false,
  });
  assert.equal(
    turboRefreshes.length,
    6,
    "symlinked one-shot toolDirectory spelling must reuse the completed refresh",
  );
}

/** Each context opens its own bridge and closes no other. */
async function assertContexts(): Promise<void> {
  const { root, rootA, rootB } = authorPackages();
  // 3. Shared esbuild plugin isolates per-context bridges and closes them independently.
  const esbuildOpened: ReturnType<typeof makeBridge>[] = [];
  const esbuildPlugin = createEsbuildOptions(
    resolveOptions({ plugins: false }),
    isTransformTarget,
    (bridgeRoot) => {
      const created = makeBridge(bridgeRoot);
      esbuildOpened.push(created);
      return created.instance;
    },
  );
  const ctxA = openContext(esbuildPlugin, rootA);
  const ctxB = openContext(esbuildPlugin, rootB);
  const ctxUnstarted = openContext(esbuildPlugin, root);

  ctxA.start();
  await ctxA.load(path.join(rootA, "src", "a.ts"));
  ctxB.start();
  await ctxB.load(path.join(rootB, "src", "b.ts"));

  assert.deepEqual(
    esbuildOpened.map((entry) => entry.label),
    [path.resolve(rootA), path.resolve(rootB)],
    "each esbuild context must open its own bridge anchored to its own absWorkingDir",
  );
  // Disposing an unstarted context touches neither active bridge.
  ctxUnstarted.dispose();
  assert.equal(esbuildOpened[0]!.closes, 0);
  assert.equal(esbuildOpened[1]!.closes, 0);

  // Disposing ctxA closes only ctxA's bridge while ctxB remains alive.
  ctxA.dispose();
  assert.equal(
    esbuildOpened[0]!.closes,
    1,
    "disposing ctxA must close ctxA's bridge immediately",
  );
  assert.equal(
    esbuildOpened[1]!.closes,
    0,
    "disposing ctxA must not close sibling ctxB's bridge",
  );

  // ctxB continues advancing its own pass and closes cleanly on its own dispose.
  ctxB.start();
  assert.equal(esbuildOpened[1]!.begins, 2);
  ctxB.dispose();
  assert.equal(esbuildOpened[1]!.closes, 1);
}

/** A load that outlives its context reaches neither the old nor a new bridge. */
async function assertDisposalDuringLoad(): Promise<void> {
  const { rootA } = authorPackages();
  // 4. onDispose during an in-flight onLoad neither throws nor registers into the closed bridge or a replacement bridge.
  const raceBridges: ReturnType<typeof makeBridge>[] = [];
  const makeGate = () => {
    let notifyEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      notifyEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { entered, notifyEntered, gate, release };
  };
  let nextGate: ReturnType<typeof makeGate> | undefined;
  const recordFile = path.join(rootA, "node_modules", "project-record.json");
  const racePlugin = createEsbuildOptions(
    resolveOptions({ plugins: false }),
    isTransformTarget,
    (bridgeRoot) => {
      const created = makeBridge(bridgeRoot);
      raceBridges.push(created);
      return created.instance;
    },
    async (_id, source, _opts, _aliases, _cache, hooks) => {
      const gate = nextGate;
      nextGate = undefined;
      if (gate !== undefined) {
        gate.notifyEntered();
        await gate.gate;
      }
      hooks?.project?.register({
        failed: false,
        inputs: () => [],
        record: recordFile,
      });
      return { code: source };
    },
  );
  const raceCtx = openContext(racePlugin, rootA);

  // 4a. Dispose while onLoad is suspended and resume while bridge === undefined.
  const firstGate = makeGate();
  nextGate = firstGate;
  raceCtx.start();
  const inFlightLoad = raceCtx.load(path.join(rootA, "src", "a.ts"));
  await firstGate.entered;
  assert.equal(raceBridges.length, 1);
  raceCtx.dispose();
  assert.equal(raceBridges[0]!.closes, 1);
  firstGate.release();
  const raceResult = await inFlightLoad;
  assert.equal(
    raceResult?.errors,
    undefined,
    "onDispose during an in-flight onLoad must not cause registerProjectRecord to throw",
  );
  assert.equal(
    raceBridges[0]!.registers,
    0,
    "in-flight onLoad must not register into an already closed bridge",
  );
  assert.ok(
    raceResult?.watchFiles?.includes(recordFile),
    "in-flight onLoad must still report recordFile in watchFiles",
  );

  // 4b. Dispose while a second onLoad is suspended, restart and complete a live
  // load opening a replacement bridge BEFORE releasing the suspended onLoad.
  const secondGate = makeGate();
  nextGate = secondGate;
  raceCtx.start();
  const replacedInFlightLoad = raceCtx.load(path.join(rootA, "src", "a.ts"));
  await secondGate.entered;
  assert.equal(raceBridges.length, 2);
  raceCtx.dispose();
  assert.equal(raceBridges[1]!.closes, 1);

  raceCtx.start();
  const liveResult = await raceCtx.load(path.join(rootA, "src", "a.ts"));
  assert.equal(liveResult?.errors, undefined);
  assert.equal(raceBridges.length, 3);
  assert.equal(
    raceBridges[2]!.registers,
    1,
    "live onLoad must register into its active replacement bridge",
  );

  secondGate.release();
  const replacedResult = await replacedInFlightLoad;
  assert.equal(
    replacedResult?.errors,
    undefined,
    "onDispose followed by restart during an in-flight onLoad must not throw",
  );
  assert.equal(
    raceBridges[1]!.registers,
    0,
    "stale in-flight onLoad must not register into its closed bridge",
  );
  assert.equal(
    raceBridges[2]!.registers,
    1,
    "stale in-flight onLoad must not register into a replacement bridge opened after dispose",
  );
  assert.ok(
    replacedResult?.watchFiles?.includes(recordFile),
    "stale in-flight onLoad must still report recordFile in watchFiles",
  );
  raceCtx.dispose();
  assert.equal(raceBridges[2]!.closes, 1);
}
