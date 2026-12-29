import { BootTtscWorkerTerminationError } from "@ttsc/wasm";
import assert from "node:assert/strict";

import {
  type PlaygroundBootPhase,
  PlaygroundCompileSession,
  mergePlaygroundDiagnostics,
} from "../../../../packages/playground/src/react/internal/PlaygroundCompileSession";
import { PlaygroundCompilerLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundCompilerLifecycle";
import { PlaygroundDependencySession } from "../../../../packages/playground/src/react/internal/PlaygroundDependencySession";
import { PlaygroundExecutionLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundExecutionLifecycle";
import { PlaygroundSource } from "../../../../packages/playground/src/react/internal/PlaygroundSource";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";
import { expireTimer } from "../../../utils/src/internal/expireTimer";

/**
 * Verifies the playground compile session owns boot, debounced scheduling,
 * compile/lint fencing, Execute bundle Worker gating, terminal recovery, and
 * diagnostic deduplication without a DOM.
 *
 * 1. Eagerly boot, fail first, then retry via `retryBoot()` and reach `"ready"`.
 * 2. Schedule two edits within the 280ms debounce window and verify only the
 *    second snapshot compiles and lints; disabling lint clears lint
 *    diagnostics.
 * 3. Trigger a transient compile failure and verify prior lint diagnostics stay
 *    intact and `bootPhase` stays `"ready"`.
 * 4. Gate overlapping `bundle()` requests behind an active compile and verify a
 *    superseded Execute attempt dispatches zero `service.bundle` RPCs.
 * 5. Trigger a terminal `BootTtscWorkerTerminationError` and verify Worker reset
 *    plus `"failed"` boot phase, and verify `mergePlaygroundDiagnostics`.
 *
 * @evidence contracts/testing.md#behavioral-verification PlaygroundCompileSession drives boot, schedule, run, bundle and retryBoot against injected Worker doubles and expireTimer.
 * @evidence contracts/testing.md#independent-expectations Exact RPC call lists, preserved lint findings, 0 superseded bundle dispatches and deduplicated diagnostic keys derive directly from the session contract.
 * @evidence contracts/testing.md#distinguishing-cases Debounce supersession, lint-disabled clearing, transient vs terminal errors, superseded Execute bundle gating and runtime error diagnostic synthesis each check an independent guarantee.
 * @evidence contracts/testing.md#execution-ownership In-process unit test using expireTimer and plain doubles; zero React renders, DOM nodes or Workers run.
 */
export const test_playground_compile_session_schedules_fences_and_recovers =
  async (): Promise<void> => {
    const lifecycle = new PlaygroundCompilerLifecycle();
    const execution = new PlaygroundExecutionLifecycle();
    const source = new PlaygroundSource("export const a = 1;");

    const phases: PlaygroundBootPhase[] = [];
    const bootErrors: unknown[] = [];
    const results: ICompilerService.IResult[] = [];
    const lintHistory: ICompilerService.IDiagnostic[][] = [];
    const compileCalls: string[] = [];
    const bundleCalls: string[] = [];
    let resetCount = 0;
    let failConnectOnce = true;

    let compileGate: {
      entered: () => void;
      promise: Promise<void>;
      release: () => void;
    } | null = null;
    let nextCompileResult: ICompilerService.IResult = {
      type: "success",
      target: "javascript",
      value: "export const a = 1;",
    };
    let nextCompileError: unknown = null;
    const lintFinding: ICompilerService.IDiagnostic = {
      line: 1,
      column: 1,
      length: 6,
      severity: "warning",
      message: "unused export",
      code: "TS9001",
    };

    const service: ICompilerService = {
      installDependencies: async () => ({ installed: [], fileCount: 0 }),
      compile: async (props) => {
        compileCalls.push(props.source);
        if (compileGate !== null) {
          const gate = compileGate;
          compileGate = null;
          gate.entered();
          await gate.promise;
        }
        if (nextCompileError !== null) {
          const error = nextCompileError;
          nextCompileError = null;
          throw error;
        }
        return nextCompileResult;
      },
      lint: async () => ({ diagnostics: [lintFinding] }),
      bundle: async (props) => {
        bundleCalls.push(props.source);
        return {
          type: "success",
          target: "javascript",
          value: `/* bundle */ ${props.source}`,
        };
      },
    };

    const connect = async (): Promise<ICompilerService> => {
      if (failConnectOnce) {
        failConnectOnce = false;
        throw new Error("initial boot failed");
      }
      return service;
    };
    const resetClient = async (): Promise<void> => {
      resetCount++;
    };

    const dependencies = new PlaygroundDependencySession({
      lifecycle,
      source,
      preinstalledPackages: ["typia"],
      connect,
      resetClient,
      onEditorLibs: () => {},
      onProgress: () => {},
      onPackages: () => {},
    });

    const compile = new PlaygroundCompileSession({
      lifecycle,
      dependencies,
      connect,
      resetClient,
      onResult: (result) => results.push(result),
      onLintDiagnostics: (diagnostics) => lintHistory.push(diagnostics),
      onBootPhase: (phase) => phases.push(phase),
      onBootError: (error) => bootErrors.push(error),
    });

    // 1. Initial boot fails, retryBoot resets client and reaches ready.
    const staleGen = lifecycle.capture();
    const cancelBoot = compile.boot();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(phases.at(-1), "failed");
    assert.ok(bootErrors.at(-1) instanceof Error);
    cancelBoot();

    await compile.retryBoot();
    assert.equal(resetCount, 1);
    assert.equal(phases.at(-1), "ready");

    // Stale generation claim returns undefined; fresh boot() succeeds to ready.
    assert.equal(compile.invalidateGeneration("stale", staleGen), undefined);
    const cancelReadyBoot = compile.boot();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(phases.at(-1), "ready");
    cancelReadyBoot();

    // retryBoot() handles connect failure and superseded reset cleanly.
    failConnectOnce = true;
    await compile.retryBoot();
    assert.equal(phases.at(-1), "failed");
    await compile.retryBoot();
    assert.equal(phases.at(-1), "ready");
    const resetBefore = resetCount;

    // cancelScheduled() cancels pending debounce without running compile.
    compile.schedule(
      "export const never = 0;",
      { typia: true, lint: false },
      0,
    );
    compile.cancelScheduled();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(compileCalls, []);

    // 2. Debounce collapses superseded schedule; only the latest source compiles.
    compile.schedule("export const old = 1;", { typia: true, lint: true }, 0);
    source.update("export const latest = 2;", () =>
      compile.invalidateCompile(),
    );
    compile.schedule(source.text, { typia: true, lint: true }, source.version);
    await expireTimer(280);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(compileCalls, ["export const latest = 2;"]);
    assert.equal(results.at(-1)?.type, "success");
    assert.deepEqual(lintHistory.at(-1), [lintFinding]);

    // 3. Transient compile error preserves prior lint diagnostics and ready phase.
    nextCompileError = new Error("transient rpc timeout");
    await compile.run(source.text, { typia: true, lint: true }, source.version);
    assert.equal(results.at(-1)?.type, "error");
    assert.equal(phases.at(-1), "ready");
    assert.deepEqual(
      lintHistory.at(-1),
      [lintFinding],
      "transient compile error must not wipe last good lint output",
    );

    // Disabling lint clears lintDiagnostics on next clean compile.
    await compile.run(
      source.text,
      { typia: true, lint: false },
      source.version,
    );
    assert.deepEqual(lintHistory.at(-1), []);

    // 4. Work-count guard: superseded Execute attempt waiting behind an active
    // compile must dispatch ZERO service.bundle RPCs to the Worker.
    let releaseGate!: () => void;
    let markEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    compileGate = {
      entered: markEntered,
      promise: gatePromise,
      release: releaseGate,
    };
    const blockingCompile = compile.run(
      "export const busy = 1;",
      { typia: true, lint: false },
      source.version,
    );
    await enteredPromise;
    const generation = lifecycle.capture();
    const staleAttempt = execution.begin();
    const staleBundle = compile.bundle(
      staleAttempt,
      generation,
      "export const stale = 1;",
      { typia: true, lint: false },
      source.version,
    );
    // Let staleBundle pass installForSource + connect() and queue inside
    // lifecycle.request behind blockingCompile before superseding it.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const winningAttempt = execution.begin();
    const winningBundle = compile.bundle(
      winningAttempt,
      generation,
      "export const winner = 2;",
      { typia: true, lint: false },
      source.version,
    );
    releaseGate();
    await blockingCompile;
    assert.deepEqual(await staleBundle, { kind: "cancelled" });
    const winnerOutcome = await winningBundle;
    assert.equal(winnerOutcome.kind, "result");
    assert.deepEqual(
      bundleCalls,
      ["export const winner = 2;"],
      "superseded Execute must send zero bundle RPCs",
    );

    // 5. Terminal worker error triggers reset and flips bootPhase to failed,
    // whether returned by compile OR by lint diagnostics.
    const terminal = new BootTtscWorkerTerminationError(
      "ttscPlayground",
      new Error("wasm panic"),
    );
    let nextLintDiagnostics: ICompilerService.IDiagnostic[] = [lintFinding];
    service.lint = async () => ({ diagnostics: nextLintDiagnostics });
    nextCompileResult = {
      type: "error",
      target: "javascript",
      value: { code: terminal.code, message: terminal.message },
    };
    await compile.run(
      source.text,
      { typia: true, lint: false },
      source.version,
    );
    assert.equal(resetCount, resetBefore + 1);
    assert.equal(phases.at(-1), "failed");

    await compile.retryBoot();
    assert.equal(resetCount, resetBefore + 2);
    assert.equal(phases.at(-1), "ready");
    nextCompileResult = {
      type: "success",
      target: "javascript",
      value: "export const ok = 1;",
    };
    nextLintDiagnostics = [
      {
        line: 1,
        column: 1,
        length: 1,
        severity: "error",
        message: terminal.message,
        code: "PLUGIN",
      },
    ];
    const lintHistoryBeforeTerminal = lintHistory.length;
    await compile.run(source.text, { typia: true, lint: true }, source.version);
    assert.equal(
      resetCount,
      resetBefore + 3,
      "terminal Worker error surfaced through lint diagnostics must reset Worker",
    );
    assert.equal(phases.at(-1), "failed");
    assert.equal(
      lintHistory.length,
      lintHistoryBeforeTerminal,
      "terminal Worker error must not be published as ordinary lint diagnostics",
    );

    // Dependency errors in run() and bundle() (both non-terminal and terminal),
    // plus terminal error result in bundle().
    await compile.retryBoot();
    const depErrorSession = new PlaygroundCompileSession({
      lifecycle,
      dependencies: {
        installForSource: async () => nextDepError,
        clear: () => {},
      } as unknown as PlaygroundDependencySession,
      connect,
      resetClient,
      onResult: (result) => results.push(result),
      onLintDiagnostics: (diagnostics) => lintHistory.push(diagnostics),
      onBootPhase: (phase) => phases.push(phase),
      onBootError: (error) => bootErrors.push(error),
    });
    let nextDepError: unknown = new Error("npm 503");
    await depErrorSession.run(source.text, { typia: true, lint: false }, 0);
    assert.equal(results.at(-1)?.type, "error");
    assert.deepEqual(
      await depErrorSession.bundle(
        execution.begin(),
        lifecycle.capture(),
        source.text,
        { typia: true, lint: false },
        0,
      ),
      { kind: "dependency-error", error: nextDepError },
    );
    nextDepError = terminal;
    await depErrorSession.run(source.text, { typia: true, lint: false }, 0);
    assert.equal(phases.at(-1), "failed");
    await depErrorSession.retryBoot();
    assert.deepEqual(
      await depErrorSession.bundle(
        execution.begin(),
        lifecycle.capture(),
        source.text,
        { typia: true, lint: false },
        0,
      ),
      { kind: "cancelled" },
    );
    await depErrorSession.retryBoot();
    nextDepError = null;
    service.bundle = async () => ({
      type: "error",
      target: "javascript",
      value: { code: terminal.code, message: terminal.message },
    });
    assert.deepEqual(
      await depErrorSession.bundle(
        execution.begin(),
        lifecycle.capture(),
        source.text,
        { typia: true, lint: false },
        0,
      ),
      { kind: "cancelled" },
    );
    assert.equal(phases.at(-1), "failed");
    depErrorSession.dispose();

    // 6. mergePlaygroundDiagnostics deduplicates and synthesizes TTSC_RUNTIME.
    const dup: ICompilerService.IDiagnostic = {
      line: 2,
      column: 4,
      length: 3,
      severity: "error",
      message: "duplicate finding",
      code: "TS100",
    };
    assert.deepEqual(
      mergePlaygroundDiagnostics(
        {
          type: "failure",
          target: "javascript",
          value: "",
          diagnostics: [dup],
        },
        [dup, lintFinding],
      ),
      [dup, lintFinding],
    );
    assert.deepEqual(
      mergePlaygroundDiagnostics(
        {
          type: "error",
          target: "javascript",
          value: { message: "worker crashed" },
        },
        [],
      ),
      [
        {
          line: 1,
          column: 1,
          length: 1,
          severity: "error",
          message: "worker crashed",
          code: "TTSC_RUNTIME",
        },
      ],
    );

    // 7. Generation/epoch fencing across async boundaries in retryBoot,
    // recoverTerminalWorker, run, and bundle.
    {
      const fenceLifecycle = new PlaygroundCompilerLifecycle();
      const fencePhases: PlaygroundBootPhase[] = [];
      let resetHook: () => Promise<void> = async () => {};
      let connectHook: () => Promise<ICompilerService> = async () => service;
      let installHook: () => Promise<unknown | null> = async () => null;
      const fenceSession = new PlaygroundCompileSession({
        lifecycle: fenceLifecycle,
        dependencies: {
          installForSource: () => installHook(),
          clear: () => {},
        } as unknown as PlaygroundDependencySession,
        connect: () => connectHook(),
        resetClient: () => resetHook(),
        onResult: () => {},
        onLintDiagnostics: () => {},
        onBootPhase: (p) => fencePhases.push(p),
        onBootError: () => {},
      });

      // recoverTerminalWorker fail callback skips when replacement is superseded during reset.
      const capturedForRecover = fenceLifecycle.capture();
      resetHook = async () => {
        fenceLifecycle.invalidate();
      };
      fencePhases.length = 0;
      assert.equal(
        await fenceSession.recoverTerminalWorker(terminal, capturedForRecover),
        true,
      );
      assert.equal(fencePhases.includes("failed"), false);

      // retryBoot exits cleanly when superseded during reset, during connect resolve, and during connect reject.
      fencePhases.length = 0;
      resetHook = async () => {
        fenceLifecycle.invalidate();
      };
      await fenceSession.retryBoot();
      assert.equal(fencePhases.includes("ready"), false);

      resetHook = async () => {};
      connectHook = async () => {
        fenceLifecycle.invalidate();
        return service;
      };
      fencePhases.length = 0;
      await fenceSession.retryBoot();
      assert.equal(fencePhases.includes("ready"), false);

      connectHook = async () => {
        fenceLifecycle.invalidate();
        throw new Error("superseded boot reject");
      };
      fencePhases.length = 0;
      await fenceSession.retryBoot();
      assert.equal(fencePhases.includes("failed"), false);

      // run() exits cleanly when invalidated during install, compile, lint, or catch;
      // and recovers when compile throws a terminal Worker error.
      connectHook = async () => service;
      installHook = async () => {
        fenceSession.invalidateCompile();
        return null;
      };
      await fenceSession.run("const a = 1;", { typia: true, lint: true }, 0);

      installHook = async () => null;
      const origCompile = service.compile;
      const origLint = service.lint;
      service.compile = async () => {
        fenceSession.invalidateCompile();
        return { type: "success", target: "javascript", value: "" };
      };
      await fenceSession.run("const a = 1;", { typia: true, lint: true }, 0);

      service.compile = async () => ({
        type: "success",
        target: "javascript",
        value: "",
      });
      service.lint = async () => {
        fenceSession.invalidateCompile();
        return { diagnostics: [] };
      };
      await fenceSession.run("const a = 1;", { typia: true, lint: true }, 0);

      service.compile = async () => {
        fenceSession.invalidateCompile();
        throw new Error("stale compile throw");
      };
      await fenceSession.run("const a = 1;", { typia: true, lint: false }, 0);

      fencePhases.length = 0;
      service.compile = async () => {
        throw terminal;
      };
      await fenceSession.run("const a = 1;", { typia: true, lint: false }, 0);
      assert.equal(fencePhases.at(-1), "failed");
      service.compile = origCompile;
      service.lint = origLint;

      // bundle() returns cancelled when attempt is invalidated during installForSource.
      const bundleAttempt = execution.begin();
      installHook = async () => {
        execution.invalidate("cancelled during install");
        return null;
      };
      assert.deepEqual(
        await fenceSession.bundle(
          bundleAttempt,
          fenceLifecycle.capture(),
          "const a = 1;",
          { typia: true, lint: false },
          0,
        ),
        { kind: "cancelled" },
      );

      fenceSession.dispose();
    }

    compile.dispose();
    dependencies.dispose();
  };
