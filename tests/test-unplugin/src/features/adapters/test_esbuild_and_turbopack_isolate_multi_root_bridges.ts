import assert from "node:assert/strict";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { createEsbuildOptions } from "../../../../../packages/unplugin/src/core/esbuild/createEsbuildOptions";
import { isTransformTarget } from "../../../../../packages/unplugin/src/core/isTransformTarget";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Turbopack watch state and esbuild contexts isolate watch bridges and
 * record refreshes across distinct monorepo roots.
 *
 * A single Turbopack worker or shared esbuild plugin instance can serve modules
 * across multiple package roots. Sharing one bridge or one arguments-identity
 * flag across roots anchored later packages on the first package's root,
 * skipped persisted-record refreshes for sibling roots, suppressed retries
 * after a failed refresh, and kept an earlier esbuild context's bridge alive
 * until an unrelated sibling context disposed.
 *
 * 1. Prepare watching Turbopack deliveries for two distinct package roots with the
 *    same compiler arguments and assert each opens its own bridge and refreshes
 *    its own tool directory; verify repeat deliveries reuse them and changed
 *    arguments re-refresh.
 * 2. Inject a one-time refresh failure in both watching and one-shot modes and
 *    verify the next delivery retries refreshing instead of treating the failed
 *    attempt as complete.
 * 3. Share one `createEsbuildOptions` plugin across two contexts with distinct
 *    `absWorkingDir` roots plus an unstarted third context; assert each active
 *    context opens its own root-anchored bridge and closes it independently on
 *    `onDispose`.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls createTurbopackWatchState and createEsbuildOptions with injected bridge/refresh observers across real temporary multi-package fixtures, asserting per-root bridge isolation, refresh retries and independent disposal.
 * @evidence contracts/testing.md#independent-expectations Literal package root paths, refresh counts, error injections and close counts independently specify multi-root isolation and retry expectations without reading production internals.
 * @evidence contracts/testing.md#distinguishing-cases Distinct roots with equal arguments contrast with repeated same-root deliveries, changed arguments, transient refresh failures in watching vs one-shot modes, overlapping esbuild contexts and an unstarted context disposal.
 * @evidence contracts/testing.md#execution-ownership In-process source unit using injected HostWatchBridge doubles and temporary source files; no native watcher, compiler binary, esbuild binary or Next.js server runs.
 */
export async function test_esbuild_and_turbopack_isolate_multi_root_bridges(): Promise<void> {
  const root = TestProject.createProject({
    "packages/pkg-a/src/a.ts": "export const a = 1;\n",
    "packages/pkg-b/src/b.ts": "export const b = 2;\n",
  });
  const rootA = path.join(root, "packages", "pkg-a");
  const rootB = path.join(root, "packages", "pkg-b");
  const toolA = path.join(rootA, "node_modules", ".cache", "ttsc");
  const toolB = path.join(rootB, "node_modules", ".cache", "ttsc");

  const makeBridge = (label: string) => {
    let seq = 0;
    let closed = 0;
    const instance: HostWatchBridge = {
      begin: () => ++seq,
      close: async () => {
        closed += 1;
      },
      compiled: () => undefined,
      owes: () => false,
      register: () => undefined,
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
    };
  };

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
  const makeContext = (absWorkingDir: string) => {
    let onStart: (() => void) | undefined;
    let onDispose: (() => void) | undefined;
    let onLoad:
      | ((args: { path: string }) => Promise<{ contents?: string } | undefined>)
      | undefined;
    const build = {
      initialOptions: { absWorkingDir },
      onStart: (fn: () => void) => {
        onStart = fn;
      },
      onDispose: (fn: () => void) => {
        onDispose = fn;
      },
      onLoad: (
        _opts: unknown,
        fn: (args: {
          path: string;
        }) => Promise<{ contents?: string } | undefined>,
      ) => {
        onLoad = fn;
      },
    };
    esbuildPlugin.esbuild!.setup!(build as never);
    return {
      start: () => onStart!(),
      dispose: () => onDispose!(),
      load: (file: string) => onLoad!({ path: file }),
    };
  };

  const ctxA = makeContext(rootA);
  const ctxB = makeContext(rootB);
  const ctxUnstarted = makeContext(root);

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
