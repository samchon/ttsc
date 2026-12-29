import assert from "node:assert/strict";

import { collectExternalPackageNames } from "../../../../packages/playground/src/npm/collectExternalPackageNames";
import { PlaygroundCompilerLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundCompilerLifecycle";
import { PlaygroundDependencySession } from "../../../../packages/playground/src/react/internal/PlaygroundDependencySession";
import { PlaygroundSource } from "../../../../packages/playground/src/react/internal/PlaygroundSource";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";
import type { IPlaygroundDependencyInstallResult } from "../../../../packages/playground/src/structures/IPlaygroundDependencyInstallResult";
import type { IPlaygroundDependencyProgress } from "../../../../packages/playground/src/structures/IPlaygroundDependencyProgress";
import { expireTimer } from "../../../utils/src/internal/expireTimer";

function makeInstallResult(
  packages: readonly string[],
): IPlaygroundDependencyInstallResult {
  const compilerFiles: Record<string, string> = {};
  const editorLibs: Record<string, string> = {};
  const runtimeFiles: Record<string, string> = {};
  for (const name of packages) {
    compilerFiles[`node_modules/${name}/index.d.ts`] =
      `export const ${name}: number;`;
    editorLibs[`file:///node_modules/${name}/index.d.ts`] =
      `export const ${name}: number;`;
    runtimeFiles[`${name}/index.js`] = `module.exports = { ${name}: 1 };`;
  }
  return {
    resolvedDependencies: packages.map((name) => ({
      name,
      registryName: name,
      version: "1.0.0",
      requests: [{ optional: false, range: "*", requester: "source" }],
    })),
    packages: packages.map((name) => ({
      name,
      registryName: name,
      version: "1.0.0",
      tarball: `https://registry.example/${name}-1.0.0.tgz`,
      fileCount: 1,
      declarationCount: 1,
    })),
    compilerFiles,
    editorLibs,
    runtimeFiles,
  };
}

/**
 * Verifies the playground dependency session scans each source version once,
 * cancels quiet waits immediately on edit, performs additive vs replacement
 * installs, and reconciles failed or stale Worker mutations.
 *
 * 1. Cancel an install during the 900ms quiet wait and verify the queue unblocks
 *    immediately without waiting out the old quiet timer.
 * 2. Complete an additive install of `alpha` and assert `collectPackages` ran
 *    exactly once (not twice across the quiet wait), then verify an unchanged
 *    root set runs zero installs.
 * 3. Replace `alpha` with `beta` and assert the Worker resets before mounting
 *    `beta`, replacing `editorLibs` and `runtimeFiles` cleanly.
 * 4. Trigger an install failure, verify error progress + dismissal timer, and
 *    reconcile a mid-RPC source edit by resetting the mutated Worker.
 *
 * @evidence contracts/testing.md#behavioral-verification PlaygroundDependencySession runs with injected discovery, installer and Worker service doubles, checking exact scan counts, abortable quiet wait, additive/replacement maps and Worker reset ordering.
 * @evidence contracts/testing.md#independent-expectations Exact lex count of 1 per version, 0 installs on unchanged roots, exact mounted file keys and reset counters follow directly from the session contract.
 * @evidence contracts/testing.md#distinguishing-cases Quiet-wait cancellation, additive install, root-removal replacement, registry error with dismiss timer and mid-RPC source supersession each test a distinct transition.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test using expireTimer and plain async doubles; zero DOM, network or Workers run.
 */
export const test_playground_dependency_session_installs_cancels_and_replaces =
  async (): Promise<void> => {
    const lifecycle = new PlaygroundCompilerLifecycle();
    const source = new PlaygroundSource('import "alpha";');
    let editorLibs: Record<string, string> = {};
    const progresses: Array<IPlaygroundDependencyProgress | null> = [];
    const packageBatches: string[][] = [];
    const mountedBatches: string[][] = [];
    const installRequests: Array<{
      requested: string[];
      priorNames: string[];
    }> = [];
    let resetCount = 0;
    let lexCalls = 0;
    let nextInstallError: Error | null = null;
    let onMountStart: (() => void) | null = null;

    const service = {
      installDependencies: async (
        props: ICompilerService.IInstallDependenciesProps,
      ) => {
        onMountStart?.();
        mountedBatches.push(props.packages.map((entry) => entry.name));
        return {
          installed: props.packages,
          fileCount: Object.keys(props.files).length,
        };
      },
    } as unknown as ICompilerService;

    const session = new PlaygroundDependencySession({
      lifecycle,
      source,
      preinstalledPackages: () => ["typia"],
      connect: async () => service,
      resetClient: async () => {
        resetCount++;
      },
      onEditorLibs: (next) => {
        editorLibs = typeof next === "function" ? next(editorLibs) : next;
      },
      onProgress: (progress) => progresses.push(progress),
      onPackages: (packages) => packageBatches.push(packages),
      collectPackages: (text, ignored) => {
        lexCalls++;
        return collectExternalPackageNames(text, ignored);
      },
      installDependencies: async (packageNames, opts) => {
        const requested = [...packageNames];
        installRequests.push({
          requested,
          priorNames: [...(opts?.installedDependencies ?? [])].map(
            (dependency) => dependency.name,
          ),
        });
        if (nextInstallError) {
          const error = nextInstallError;
          nextInstallError = null;
          throw error;
        }
        opts?.onProgress?.({
          phase: "done",
          packageName: requested[0],
          version: "1.0.0",
          completed: requested.length,
          total: requested.length,
          message: "installed",
        });
        return makeInstallResult(requested);
      },
      quietMs: 900,
      doneDismissMs: 350,
      errorDismissMs: 2400,
    });

    // 1. Superseding during the 900ms quiet wait must cancel the timer immediately
    // without blocking the queue for 900ms.
    const canceledInstall = session.installForSource(
      source.text,
      source.version,
    );
    await Promise.resolve();
    source.update('import "alpha";\nexport const v = 1;', () =>
      session.cancelPending("source changed"),
    );
    assert.equal(await canceledInstall, null);
    assert.equal(installRequests.length, 0);

    // 2. Additive install scans the source ONCE (work-count guard) and mounts alpha.
    lexCalls = 0;
    const alphaInstall = session.installForSource(source.text, source.version);
    await expireTimer(900);
    assert.equal(await alphaInstall, null);
    assert.equal(lexCalls, 1, "must lex each source version at most once");
    assert.deepEqual(installRequests, [
      { requested: ["alpha"], priorNames: [] },
    ]);
    assert.deepEqual(mountedBatches, [["alpha"]]);
    assert.deepEqual(Object.keys(editorLibs), [
      "file:///node_modules/alpha/index.d.ts",
    ]);
    assert.deepEqual(Object.keys(session.runtimeFiles), ["alpha/index.js"]);
    await expireTimer(350);
    assert.equal(progresses.at(-1), null);

    // Unchanged roots perform zero installs.
    assert.equal(
      await session.installForSource(source.text, source.version),
      null,
    );
    assert.equal(installRequests.length, 1);

    // 3. Removing alpha and adding beta replaces the Worker and clears old files.
    source.update('import "beta";', () =>
      session.cancelPending("source changed"),
    );
    const replaceInstall = session.installForSource(
      source.text,
      source.version,
    );
    await expireTimer(900);
    assert.equal(await replaceInstall, null);
    assert.equal(resetCount, 1);
    assert.deepEqual(installRequests.at(-1), {
      requested: ["beta"],
      priorNames: [],
    });
    assert.deepEqual(Object.keys(editorLibs), [
      "file:///node_modules/beta/index.d.ts",
    ]);
    assert.deepEqual(Object.keys(session.runtimeFiles), ["beta/index.js"]);
    await expireTimer(350);

    // 4. Registry failure surfaces error progress, returns the error, and dismisses.
    source.update('import "beta";\nimport "gamma";', () =>
      session.cancelPending("source changed"),
    );
    nextInstallError = new Error("registry 500");
    const failedInstall = session.installForSource(source.text, source.version);
    await expireTimer(900);
    const returnedError = await failedInstall;
    assert.ok(returnedError instanceof Error);
    assert.equal(returnedError.message, "registry 500");
    assert.equal(progresses.at(-1)?.phase, "error");
    await expireTimer(2400);
    assert.equal(progresses.at(-1), null);

    // 5. Source edit landing during non-cancellable Worker mount triggers reset.
    onMountStart = () => {
      source.update('import "delta";', () => {});
    };
    const midMountInstall = session.installForSource(
      'import "beta";\nimport "gamma";',
      source.version,
    );
    await expireTimer(900);
    assert.equal(await midMountInstall, null);
    assert.equal(resetCount, 2, "stale Worker mutation must trigger reset");
    assert.deepEqual(editorLibs, {});
    assert.deepEqual(session.runtimeFiles, {});

    // 6. clear() resets state, quietMs: 0 skips quiet timer, abort error stays
    // silent, workerMutated RPC throw resets Worker, and empty replacement clears roots.
    session.clear("manual reset");
    let mountThrowOnce = false;
    let emptyCompilerFilesOnce = false;
    const fastSource = new PlaygroundSource('import "zeta";');
    let fastResets = 0;
    const fastSession = new PlaygroundDependencySession({
      lifecycle,
      source: fastSource,
      preinstalledPackages: ["typia"],
      connect: async () =>
        ({
          installDependencies: async (
            props: ICompilerService.IInstallDependenciesProps,
          ) => {
            if (mountThrowOnce) {
              mountThrowOnce = false;
              throw new Error("worker mount failed");
            }
            return {
              installed: props.packages,
              fileCount: Object.keys(props.files).length,
            };
          },
        }) as unknown as ICompilerService,
      resetClient: async () => {
        fastResets++;
      },
      onEditorLibs: () => {},
      onProgress: (p) => progresses.push(p),
      onPackages: (p) => packageBatches.push(p),
      installDependencies: async (packageNames, opts) => {
        if (nextInstallError) {
          const err = nextInstallError;
          nextInstallError = null;
          throw err;
        }
        if (emptyCompilerFilesOnce) {
          emptyCompilerFilesOnce = false;
          return {
            resolvedDependencies: [],
            packages: [],
            compilerFiles: {},
            editorLibs: {},
            runtimeFiles: {},
          };
        }
        opts?.onProgress?.({
          phase: "done",
          completed: 1,
          total: 1,
          message: "ok",
        });
        return makeInstallResult([...packageNames]);
      },
      quietMs: 0,
      doneDismissMs: 50,
      errorDismissMs: 50,
    });

    // AbortError thrown by installer stays silent and returns null.
    const abortErr = new Error("aborted by caller");
    abortErr.name = "AbortError";
    nextInstallError = abortErr;
    assert.equal(
      await fastSession.installForSource(fastSource.text, fastSource.version),
      null,
    );

    // Worker mount throw sets workerMutated and resets Worker before returning error.
    mountThrowOnce = true;
    const mountErr = await fastSession.installForSource(
      fastSource.text,
      fastSource.version,
    );
    assert.ok(mountErr instanceof Error);
    assert.equal(mountErr.message, "worker mount failed");
    assert.equal(fastResets, 1);

    // Clean install then root removal with empty compilerFiles resets Worker cleanly.
    assert.equal(
      await fastSession.installForSource(fastSource.text, fastSource.version),
      null,
    );
    fastSource.update("export const plain = 1;", () => {});
    emptyCompilerFilesOnce = true;
    assert.equal(
      await fastSession.installForSource(fastSource.text, fastSource.version),
      null,
    );
    assert.equal(fastResets, 2);

    // Stale version returns null immediately without installing.
    assert.equal(
      await fastSession.installForSource(
        'import "never";',
        fastSource.version - 1,
      ),
      null,
    );

    // 7. In-flight abort (createAbortError) and async fencing across install,
    // replacement reset, connect, and error recovery.
    {
      const fenceLifecycle = new PlaygroundCompilerLifecycle();
      const fenceSource = new PlaygroundSource('import "alpha";');
      let installBehavior: (
        pkgs: readonly string[],
        signal?: AbortSignal,
      ) => Promise<IPlaygroundDependencyInstallResult> = async (pkgs) =>
        makeInstallResult(pkgs);
      let resetBehavior: () => Promise<void> = async () => {};
      let connectBehavior: () => Promise<ICompilerService> = async () =>
        service;
      const fenceSession = new PlaygroundDependencySession({
        lifecycle: fenceLifecycle,
        source: fenceSource,
        preinstalledPackages: ["typia"],
        connect: () => connectBehavior(),
        resetClient: () => resetBehavior(),
        onEditorLibs: () => {},
        onProgress: () => {},
        onPackages: () => {},
        installDependencies: (pkgs, opts) =>
          installBehavior([...pkgs], opts?.signal),
        quietMs: 0,
        doneDismissMs: 50,
        errorDismissMs: 50,
      });

      // cancelPending while installDependencies is active aborts with createAbortError.
      let seenAbortName = "";
      installBehavior = async (_pkgs, signal) => {
        fenceSession.cancelPending("user typed");
        seenAbortName =
          signal?.reason instanceof Error ? signal.reason.name : "";
        throw signal?.reason ?? new Error("expected abort");
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );
      assert.equal(seenAbortName, "AbortError");

      // Source edit landing before installDependencies resolves returns null cleanly.
      installBehavior = async (pkgs) => {
        fenceSource.update('import "alpha";\nexport const v = 1;', () => {});
        return makeInstallResult(pkgs);
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      // Source edit during connect() returns null before mutating Worker.
      installBehavior = async (pkgs) => makeInstallResult(pkgs);
      connectBehavior = async () => {
        fenceSource.update('import "alpha";\nexport const v = 2;', () => {});
        return service;
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      // Mount alpha cleanly, then test replacing=true resetClient fencing:
      // (a) generation invalidated during resetClient; (b) source edited during resetClient.
      connectBehavior = async () => service;
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );
      fenceSource.update('import "beta";', () => {});
      resetBehavior = async () => {
        fenceLifecycle.invalidate();
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      // Re-mount alpha, then replace with beta while editing source during resetClient.
      resetBehavior = async () => {};
      fenceSource.update('import "alpha";', () => {});
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );
      fenceSource.update('import "beta";', () => {});
      resetBehavior = async () => {
        fenceSource.update('import "gamma";', () => {});
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      // Catch fencing: (a) generation invalidated while install throws;
      // (b) source edited while install throws;
      // (c) generation invalidated during catch resetWorker after workerMutated throw.
      resetBehavior = async () => {};
      installBehavior = async () => {
        fenceLifecycle.invalidate();
        throw new Error("stale gen install error");
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      installBehavior = async () => {
        fenceSource.update('import "delta";', () => {});
        throw new Error("stale source install error");
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      installBehavior = async (pkgs) => makeInstallResult(pkgs);
      connectBehavior = async () =>
        ({
          installDependencies: async () => {
            throw new Error("mutated worker failure");
          },
        }) as unknown as ICompilerService;
      resetBehavior = async () => {
        fenceLifecycle.invalidate();
      };
      assert.equal(
        await fenceSession.installForSource(
          fenceSource.text,
          fenceSource.version,
        ),
        null,
      );

      fenceSession.dispose();
    }

    fastSession.dispose();
    session.dispose();
  };
