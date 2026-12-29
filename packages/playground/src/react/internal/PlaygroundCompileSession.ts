import { describeError } from "../../compiler/internal/describeError";
import { normalizeError } from "../../compiler/normalizeError";
import type { ICompilerService } from "../../structures/ICompilerService";
import type { ITransformOptions } from "../../structures/ITransformOptions";
import type {
  IPlaygroundCompilerGeneration,
  PlaygroundCompilerLifecycle,
} from "./PlaygroundCompilerLifecycle";
import type { PlaygroundDependencySession } from "./PlaygroundDependencySession";
import type { IPlaygroundExecutionAttempt } from "./PlaygroundExecutionLifecycle";
import {
  recoverTerminalCompilerWorker,
  requiresCompilerWorkerReplacement,
} from "./recoverTerminalCompilerWorker";

const DEFAULT_DEBOUNCE_MS = 280;

/**
 * Boot phase of the playground compiler Worker.
 *
 * @evidence contracts/common.md#principled-implementation Three literal phases distinguish initial startup, ready compilation and terminal boot failure.
 * @evidence contracts/common.md#clear-and-simple-design Shared discriminant between PlaygroundCompileSession and PlaygroundShell.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Transient compile errors never forge a failed boot phase.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the three states under the documentation skill.
 */
export type PlaygroundBootPhase = "booting" | "ready" | "failed";

/**
 * Collaborators and UI state callbacks consumed by
 * {@link PlaygroundCompileSession}.
 *
 * @evidence contracts/common.md#principled-implementation Injects Worker transport, dependency installation and UI state publishers so scheduling, fencing and recovery run without React or a DOM.
 * @evidence contracts/common.md#clear-and-simple-design Separates scheduling and generation recovery from rendering and execution isolation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production binds real client/React callbacks while tests pass plain doubles with no monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the injected boundary under the documentation skill.
 */
export interface IPlaygroundCompileSessionOptions {
  /** Shared compiler Worker generation and request serialization lifecycle. */
  lifecycle: PlaygroundCompilerLifecycle;

  /** Dependency installer sharing the same compiler Worker generation. */
  dependencies: PlaygroundDependencySession;

  /**
   * Connect to (or reuse) the active compiler Worker service.
   *
   * @evidence contracts/common.md#principled-implementation Returns the current generation's compiler RPC service or rejects with the real boot failure.
   * @evidence contracts/common.md#clear-and-simple-design Keeps client connection ownership outside compile scheduling.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates to the compiler client boundary without fabricating a fallback service.
   * @evidence contracts/common.md#meaningful-documentation Native prose states connection reuse under the documentation skill.
   */
  connect: () => Promise<ICompilerService>;

  /**
   * Terminate and clear the active compiler Worker.
   *
   * @evidence contracts/common.md#principled-implementation Disposes the active Worker generation before retry or recovery reconnects.
   * @evidence contracts/common.md#clear-and-simple-design Keeps Worker teardown behind one injected callback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the client's supported reset boundary instead of patching transport internals.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal responsibility under the documentation skill.
   */
  resetClient: () => Promise<void>;

  /**
   * Publish the latest compile result.
   *
   * @evidence contracts/common.md#principled-implementation Delivers only generation- and epoch-fenced compile outcomes to the shell.
   * @evidence contracts/common.md#clear-and-simple-design Separates React state updates from compile orchestration.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes actual compiler or error results without synthetic success fallbacks.
   * @evidence contracts/common.md#meaningful-documentation Native prose states publication role under the documentation skill.
   */
  onResult: (result: ICompilerService.IResult) => void;

  /**
   * Publish the latest lint diagnostics.
   *
   * @evidence contracts/common.md#principled-implementation Delivers fenced lint findings or an empty list when linting is explicitly disabled.
   * @evidence contracts/common.md#clear-and-simple-design Keeps lint state updates decoupled from React hooks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invoked only after a fenced lint result or explicit lint-off compile, never to wipe findings on transient errors.
   * @evidence contracts/common.md#meaningful-documentation Native prose states lint publication role under the documentation skill.
   */
  onLintDiagnostics: (diagnostics: ICompilerService.IDiagnostic[]) => void;

  /**
   * Publish boot phase transitions.
   *
   * @evidence contracts/common.md#principled-implementation Reports booting, ready and terminal failed phases for the current generation only.
   * @evidence contracts/common.md#clear-and-simple-design Isolates boot UI state from session coordination.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Receives real lifecycle transitions without masking terminal boot failures.
   * @evidence contracts/common.md#meaningful-documentation Native prose states phase publication under the documentation skill.
   */
  onBootPhase: (phase: PlaygroundBootPhase) => void;

  /**
   * Publish or clear the terminal boot error.
   *
   * @evidence contracts/common.md#principled-implementation Preserves the deciding boot or terminal runtime error for user display and clears it on reset.
   * @evidence contracts/common.md#clear-and-simple-design Keeps error-state storage in the shell while recovery owns when it changes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Passes the real thrown value rather than fabricating a generic message.
   * @evidence contracts/common.md#meaningful-documentation Native prose states error publication and clearing under the documentation skill.
   */
  onBootError: (error: unknown) => void;

  /**
   * Notified whenever a compiler generation is invalidated.
   *
   * @evidence contracts/common.md#principled-implementation Lets dependent lifecycles such as execution abort active attempts atomically with generation invalidation.
   * @evidence contracts/common.md#clear-and-simple-design Avoids circular dependencies between compile and execution lifecycles.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Forwards the exact invalidation reason and state-publication flag without suppressing cleanup.
   * @evidence contracts/common.md#meaningful-documentation Native prose states invalidation notification semantics under the documentation skill.
   */
  onGenerationInvalidated?: (reason: string, publishState: boolean) => void;

  /**
   * Debounce delay in milliseconds for automatic compile scheduling. Defaults
   * to 280.
   */
  debounceMs?: number;
}

/**
 * Combine compile and lint diagnostics into one deduplicated list for the
 * diagnostics strip.
 *
 * Host-level runtime errors surface as a synthetic `TTSC_RUNTIME` diagnostic so
 * the diagnostics strip never claims `"0 errors"` while the result pane shows
 * an error.
 *
 * @evidence contracts/common.md#principled-implementation Maps error results to TTSC_RUNTIME, preserves failure diagnostics and deduplicates by location, code and message in source order.
 * @evidence contracts/common.md#clear-and-simple-design Pure list derivation shared between PlaygroundShell and unit tests without React hooks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves every unique finding from compile and lint without dropping errors.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains synthetic runtime diagnostic mapping under the documentation skill.
 */
export function mergePlaygroundDiagnostics(
  result: ICompilerService.IResult | null,
  lintDiagnostics: readonly ICompilerService.IDiagnostic[],
): ICompilerService.IDiagnostic[] {
  const fromCompile: ICompilerService.IDiagnostic[] = [];
  if (result?.type === "failure") {
    fromCompile.push(...result.diagnostics);
  } else if (result?.type === "error") {
    fromCompile.push({
      line: 1,
      column: 1,
      length: 1,
      severity: "error",
      message: describeError(result.value, "ttsc: unexpected error"),
      code: "TTSC_RUNTIME",
    });
  }
  const seen = new Set<string>();
  return [...fromCompile, ...lintDiagnostics].filter((diagnostic) => {
    const key = `${diagnostic.line}:${diagnostic.column}:${diagnostic.code ?? ""}:${diagnostic.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Own compiler boot, debounced compile/lint scheduling, Execute bundle gating
 * and terminal Worker recovery independently of React.
 *
 * Every Worker RPC (`compile`, `lint`, `bundle`) passes through
 * `PlaygroundCompilerLifecycle.request`, so superseded edits or clicks never
 * dispatch obsolete requests to the Worker.
 *
 * @evidence contracts/common.md#principled-implementation Compile epochs and Worker generations fence all asynchronous state publication; transient compile errors preserve prior lint diagnostics while terminal runtime failures trigger Worker replacement.
 * @evidence contracts/common.md#clear-and-simple-design Owns boot, debounce, compile/lint, bundle RPC gating and generation invalidation in one DOM-free class.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never clears lint diagnostics on transient compile errors, never flips bootPhase to failed for non-terminal errors, and never dispatches superseded Worker RPCs.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs define fencing and Worker request gating under the documentation skill.
 */
export class PlaygroundCompileSession {
  private compileEpoch = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly debounceMs: number;

  public constructor(
    private readonly options: IPlaygroundCompileSessionOptions,
  ) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  /**
   * Invalidate the current compiler Worker generation, bump compile epoch,
   * cancel debounce/dependency timers and reset boot state when publishing.
   *
   * @evidence contracts/common.md#principled-implementation Atomically advances generation and compile epochs before clearing timers, dependency state and UI state.
   * @evidence contracts/common.md#clear-and-simple-design Single invalidation owner used by client swap, unmount, retry and terminal recovery.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Conditional invalidation returns undefined for stale claimants instead of replacing a newer generation.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the conditional `expected` token and `publishState` flag under the documentation skill.
   */
  public invalidateGeneration(
    reason: string,
    expected?: IPlaygroundCompilerGeneration,
    publishState: boolean = true,
  ): IPlaygroundCompilerGeneration | undefined {
    const replacement =
      expected === undefined
        ? this.options.lifecycle.invalidate()
        : this.options.lifecycle.invalidateIfCurrent(expected);
    if (replacement === undefined) return undefined;

    this.invalidateCompile();
    this.options.dependencies.clear(reason, publishState);
    this.options.onGenerationInvalidated?.(reason, publishState);
    if (publishState) {
      this.options.onBootError(null);
      this.options.onBootPhase("booting");
    }
    return replacement;
  }

  /**
   * Bump the compile epoch and cancel any pending debounce timer without
   * replacing the compiler Worker generation.
   *
   * @evidence contracts/common.md#principled-implementation Invalidates in-flight compile/lint publication on source or option edits while keeping the mounted Worker alive.
   * @evidence contracts/common.md#clear-and-simple-design Separates source/option invalidation from full Worker replacement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Clears queued timers directly instead of letting superseded callbacks start.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains epoch-only invalidation under the documentation skill.
   */
  public invalidateCompile(): void {
    this.compileEpoch++;
    this.clearDebounce();
  }

  /**
   * Recover from a terminal Go runtime failure by claiming the generation,
   * resetting the Worker and publishing the failed boot screen.
   *
   * @evidence contracts/common.md#principled-implementation Delegates terminal classification and claim/reset/fail ordering to recoverTerminalCompilerWorker.
   * @evidence contracts/common.md#clear-and-simple-design One recovery boundary shared by compile, dependency install and Execute bundle paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns false for ordinary compile or transport failures so they stay in the diagnostics pane.
   * @evidence contracts/common.md#meaningful-documentation Native prose states terminal-only scope under the documentation skill.
   */
  public recoverTerminalWorker(
    error: unknown,
    generation: IPlaygroundCompilerGeneration,
  ): Promise<boolean> {
    let replacement: IPlaygroundCompilerGeneration | undefined;
    return recoverTerminalCompilerWorker(error, {
      claim: () => {
        replacement = this.invalidateGeneration(
          "compiler Worker replacement required",
          generation,
        );
        return replacement !== undefined;
      },
      reset: this.options.resetClient,
      fail: (terminalError) => {
        if (replacement?.isCurrent() !== true) return;
        this.options.onBootError(terminalError);
        this.options.onBootPhase("failed");
      },
    });
  }

  /**
   * Eagerly connect to the compiler Worker and publish `"ready"` or `"failed"`
   * for the captured generation. Returns a cancellation callback for cleanup.
   *
   * @evidence contracts/common.md#principled-implementation Captures the active generation before connecting so a late boot settlement cannot overwrite a newer client or disposed shell.
   * @evidence contracts/common.md#clear-and-simple-design Mirrors React effect setup/cleanup without depending on React.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reports real boot rejections directly without fabricating readiness.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the returned cleanup callback under the documentation skill.
   */
  public boot(): () => void {
    let cancelled = false;
    const generation = this.options.lifecycle.capture();
    this.options.onBootPhase("booting");
    void this.options.connect().then(
      () => {
        if (!cancelled && generation.isCurrent())
          this.options.onBootPhase("ready");
      },
      (error: unknown) => {
        if (!cancelled && generation.isCurrent()) {
          this.options.onBootError(error);
          this.options.onBootPhase("failed");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }

  /**
   * Retry booting after a terminal failure by replacing the generation,
   * resetting the client and reconnecting.
   *
   * @evidence contracts/common.md#principled-implementation Claims the failed generation before awaiting reset so overlapping clicks cannot race on two Workers.
   * @evidence contracts/common.md#clear-and-simple-design Reuses invalidateGeneration to clear dependency metadata and boot error state in one step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only publishes ready or failed while the claimed retry generation stays current.
   * @evidence contracts/common.md#meaningful-documentation Native prose states retry ordering under the documentation skill.
   */
  public async retryBoot(): Promise<void> {
    const failedGeneration = this.options.lifecycle.capture();
    const retryGeneration = this.invalidateGeneration(
      "compiler retry requested",
      failedGeneration,
    );
    if (retryGeneration === undefined) return;
    await this.options.resetClient();
    if (!retryGeneration.isCurrent()) return;
    try {
      await this.options.connect();
      if (!retryGeneration.isCurrent()) return;
      this.options.onBootPhase("ready");
    } catch (error) {
      if (!retryGeneration.isCurrent()) return;
      this.options.onBootError(error);
      this.options.onBootPhase("failed");
    }
  }

  /**
   * Debounce and schedule a compile/lint run for `(input, options, version)`.
   *
   * @evidence contracts/common.md#principled-implementation Replaces any pending debounce timer so rapid edits trigger one compile after typing settles.
   * @evidence contracts/common.md#clear-and-simple-design Keeps debounce ownership beside compile execution and disposal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cancels superseded timers instead of letting them start extra compiles.
   * @evidence contracts/common.md#meaningful-documentation Native prose states debounce behavior under the documentation skill.
   */
  public schedule(
    input: string,
    transformOptions: ITransformOptions,
    version: number,
  ): void {
    this.clearDebounce();
    const timer = setTimeout(() => {
      if (this.debounceTimer === timer) {
        this.debounceTimer = null;
        void this.run(input, transformOptions, version);
      }
    }, this.debounceMs);
    this.debounceTimer = timer;
  }

  /**
   * Execute dependency installation, compilation and optional linting for one
   * `(input, transformOptions, version)` snapshot.
   *
   * @evidence contracts/common.md#principled-implementation Fences every await by compileEpoch and generation, gates both compile and lint through lifecycle.request, and preserves prior lint diagnostics on transient failures.
   * @evidence contracts/common.md#clear-and-simple-design Runs the full compile-then-lint pipeline without React state or dead loading flags.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never sends a superseded compile or lint RPC to the Worker and never clears valid lint diagnostics on a transient compile error.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines fencing and error-retention rules under the documentation skill.
   */
  public async run(
    input: string,
    transformOptions: ITransformOptions,
    version: number,
  ): Promise<void> {
    const epoch = ++this.compileEpoch;
    const generation = this.options.lifecycle.capture();
    const isWanted = (): boolean =>
      this.compileEpoch === epoch && generation.isCurrent();
    try {
      const dependencyError = await this.options.dependencies.installForSource(
        input,
        version,
      );
      if (!isWanted()) return;
      if (dependencyError) {
        if (await this.recoverTerminalWorker(dependencyError, generation))
          return;
        this.options.onResult({
          type: "error",
          target: "javascript",
          value: normalizeError(dependencyError),
        });
        return;
      }
      const service = await this.options.connect();
      const next = await this.options.lifecycle.request(isWanted, () =>
        service.compile({ source: input, options: transformOptions }),
      );
      if (next === undefined || !isWanted()) return;
      if (
        next.type === "error" &&
        (await this.recoverTerminalWorker(next.value, generation))
      )
        return;
      this.options.onResult(next);
      if (transformOptions.lint !== false) {
        const lint = await this.options.lifecycle.request(isWanted, () =>
          service.lint({ source: input, options: transformOptions }),
        );
        if (lint === undefined || !isWanted()) return;
        const terminalLint = lint.diagnostics.find((diagnostic) =>
          requiresCompilerWorkerReplacement(diagnostic.message),
        );
        if (
          terminalLint !== undefined &&
          (await this.recoverTerminalWorker(terminalLint.message, generation))
        )
          return;
        this.options.onLintDiagnostics(lint.diagnostics);
      } else {
        this.options.onLintDiagnostics([]);
      }
    } catch (error) {
      if (!isWanted()) return;
      if (await this.recoverTerminalWorker(error, generation)) return;
      this.options.onResult({
        type: "error",
        target: "javascript",
        value: normalizeError(error),
      });
    }
  }

  /**
   * Prepare dependencies and request a CommonJS bundle for an Execute attempt,
   * gating the Worker RPC through `lifecycle.request` so superseded Execute
   * attempts never dispatch obsolete bundles.
   *
   * @evidence contracts/common.md#principled-implementation Gates bundle dispatch on both Execute attempt and Worker generation identity and routes terminal runtime errors through recoverTerminalWorker.
   * @evidence contracts/common.md#clear-and-simple-design Returns a small discriminated outcome so PlaygroundShell executes the resulting bundle cleanly without duplicating fencing logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Superseded attempts return cancelled without calling service.bundle on the Worker.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the discriminated outcome and Worker gating under the documentation skill.
   */
  public async bundle(
    attempt: IPlaygroundExecutionAttempt,
    generation: IPlaygroundCompilerGeneration,
    input: string,
    transformOptions: ITransformOptions,
    version: number,
  ): Promise<
    | { kind: "cancelled" }
    | { kind: "dependency-error"; error: unknown }
    | { kind: "result"; result: ICompilerService.IResult }
  > {
    const isWanted = (): boolean =>
      attempt.isCurrent() && generation.isCurrent();
    const dependencyError = await this.options.dependencies.installForSource(
      input,
      version,
    );
    if (!isWanted()) return { kind: "cancelled" };
    if (dependencyError) {
      if (await this.recoverTerminalWorker(dependencyError, generation))
        return { kind: "cancelled" };
      return { kind: "dependency-error", error: dependencyError };
    }
    const service = await this.options.connect();
    const compiled = await this.options.lifecycle.request(isWanted, () =>
      service.bundle({ source: input, options: transformOptions }),
    );
    if (compiled === undefined || !isWanted()) return { kind: "cancelled" };
    if (
      compiled.type === "error" &&
      (await this.recoverTerminalWorker(compiled.value, generation))
    )
      return { kind: "cancelled" };
    return { kind: "result", result: compiled };
  }

  /**
   * Cancel any pending debounce timer without invalidating an already running
   * compile epoch.
   *
   * @evidence contracts/common.md#principled-implementation Clears only the pending debounce timer so effect cleanups do not cancel an active compile.
   * @evidence contracts/common.md#clear-and-simple-design Mirrors schedule() cleanup cleanly without coupling to generation invalidation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Clears the timer handle directly rather than leaving an orphaned callback behind.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes timer cancellation from compileEpoch invalidation under the documentation skill.
   */
  public cancelScheduled(): void {
    this.clearDebounce();
  }

  /**
   * Cancel pending debounce timers and fence in-flight compile callbacks.
   *
   * @evidence contracts/common.md#principled-implementation Clears debounce timer and advances compileEpoch on teardown.
   * @evidence contracts/common.md#clear-and-simple-design One disposal method owns scheduled compile cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releases timers explicitly rather than letting callbacks fire after unmount.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal effect under the documentation skill.
   */
  public dispose(): void {
    this.invalidateCompile();
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
