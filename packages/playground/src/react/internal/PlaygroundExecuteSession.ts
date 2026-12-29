import type { IConsoleMessage } from "../../structures/IConsoleMessage";
import type { PlaygroundBundleExecutor } from "../../structures/IPlaygroundShellProps";
import type { ITransformOptions } from "../../structures/ITransformOptions";
import type { PlaygroundCompileSession } from "./PlaygroundCompileSession";
import type { PlaygroundCompilerLifecycle } from "./PlaygroundCompilerLifecycle";
import { PlaygroundConsole } from "./PlaygroundConsole";
import type { PlaygroundExecutionLifecycle } from "./PlaygroundExecutionLifecycle";
import type { PlaygroundSource } from "./PlaygroundSource";
import { describeBundleFailure } from "./describeBundleFailure";

/**
 * Collaborators and UI state callbacks consumed by
 * {@link runPlaygroundExecution}.
 *
 * @evidence contracts/common.md#principled-implementation Injects execution/compiler lifecycles, compile session, site runner and UI publishers so Execute orchestration runs without React or a DOM.
 * @evidence contracts/common.md#clear-and-simple-design Keeps execution fencing, bundle-error formatting, console forwarding and terminal Worker recovery separate from JSX rendering.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production passes real React setters and site executeBundle while unit tests pass plain doubles without monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains collaborator ownership under the documentation skill.
 */
export interface IPlaygroundExecuteSessionOptions {
  /** Authoritative execution-attempt lifecycle. */
  execution: PlaygroundExecutionLifecycle;

  /** Shared compiler Worker generation lifecycle. */
  lifecycle: PlaygroundCompilerLifecycle;

  /** Compile/bundle session owning dependency install and terminal recovery. */
  compiler: Pick<PlaygroundCompileSession, "bundle" | "recoverTerminalWorker">;

  /** Authoritative editor source text and version. */
  source: Pick<PlaygroundSource, "text" | "version">;

  /** Current transform options applied to the bundle request. */
  transformOptions: ITransformOptions;

  /**
   * Read the active runtime dependency file map for the Execute sandbox.
   *
   * @evidence contracts/common.md#principled-implementation Reads runtime files after dependency installation completes so Execute receives the mounted graph.
   * @evidence contracts/common.md#clear-and-simple-design Decouples execution orchestration from PlaygroundDependencySession internals.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the actual installed runtime file map without fabricating packages.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains post-install read timing under the documentation skill.
   */
  getRuntimeFiles: () => Record<string, string>;

  /** Site-provided bundle execution runner. */
  executeBundle: PlaygroundBundleExecutor;

  /**
   * Update the executing spinner/disabled flag.
   *
   * @evidence contracts/common.md#principled-implementation Sets executing true on start and clears it in finally only while the started attempt remains current.
   * @evidence contracts/common.md#clear-and-simple-design Keeps React state ownership in PlaygroundShell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Prevents an older attempt from clearing a newer attempt's executing state.
   * @evidence contracts/common.md#meaningful-documentation Native prose states attempt-fenced flag updates under the documentation skill.
   */
  setExecuting: (executing: boolean) => void;

  /**
   * Set or clear the bundle-failure banner message.
   *
   * @evidence contracts/common.md#principled-implementation Clears stale bundle errors before starting and publishes exact compiler or runtime bundle failures.
   * @evidence contracts/common.md#clear-and-simple-design Keeps banner UI state separate from execution logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reports real failure text without masking bundle errors.
   * @evidence contracts/common.md#meaningful-documentation Native prose states banner error publication under the documentation skill.
   */
  setBundleError: (error: string | null) => void;

  /**
   * Clear previous console messages before a new execution begins.
   *
   * @evidence contracts/common.md#principled-implementation Resets console output up front so an early failure never attributes stale logs to the new attempt.
   * @evidence contracts/common.md#clear-and-simple-design Keeps console array ownership in the shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Performs an explicit clear without discarding new attempt logs.
   * @evidence contracts/common.md#meaningful-documentation Native prose states pre-run clearing rationale under the documentation skill.
   */
  clearConsole: () => void;

  /**
   * Append one batched list of console messages from the current attempt.
   *
   * @evidence contracts/common.md#principled-implementation Invoked only by PlaygroundConsole while the attempt remains current.
   * @evidence contracts/common.md#clear-and-simple-design Keeps incremental batch appending in the shell state setter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves every message emitted by the current attempt in order.
   * @evidence contracts/common.md#meaningful-documentation Native prose states batch append ownership under the documentation skill.
   */
  appendConsole: (messages: IConsoleMessage[]) => void;
}

/**
 * Run one fenced Execute attempt: bundle the current source, surface
 * dependency/bundle failures, forward sandbox console output, recover from
 * terminal Worker failures, and release the executing state on completion.
 *
 * @evidence contracts/common.md#principled-implementation Fences bundle dispatch, console output, terminal recovery and executing cleanup by both execution attempt and compiler Worker generation identity.
 * @evidence contracts/common.md#clear-and-simple-design Extracts the full Execute orchestration out of PlaygroundShell into a pure async function testable without React or a DOM.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Superseded attempts never publish bundle errors or clear a replacement's executing state; ordinary runtime errors print to console while terminal runtime failures trigger Worker replacement.
 * @evidence contracts/common.md#meaningful-documentation Native prose summarizes the Execute lifecycle and fencing guarantees under the documentation skill.
 */
export async function runPlaygroundExecution(
  options: IPlaygroundExecuteSessionOptions,
): Promise<void> {
  const attempt = options.execution.begin();
  const generation = options.lifecycle.capture();
  options.setExecuting(true);
  options.setBundleError(null);
  // Clear the previous run's console output up front so an early failure
  // never leaves stale logs attributed to the new Execute attempt.
  options.clearConsole();
  const output = new PlaygroundConsole(attempt, options.appendConsole);
  const push = output.push.bind(output);
  try {
    const bundled = await options.compiler.bundle(
      attempt,
      generation,
      options.source.text,
      options.transformOptions,
      options.source.version,
    );
    if (bundled.kind === "cancelled") return;
    if (bundled.kind === "dependency-error") {
      push("error", [bundled.error]);
      return;
    }
    const failure = describeBundleFailure(bundled.result);
    if (failure !== null) {
      options.setBundleError(failure);
      push("error", [
        bundled.result.type === "error" ? bundled.result.value : failure,
      ]);
      return;
    }
    const code = bundled.result.value as string;
    const sandboxConsole = {
      log: (...args: unknown[]) => push("log", args),
      info: (...args: unknown[]) => push("info", args),
      warn: (...args: unknown[]) => push("warn", args),
      error: (...args: unknown[]) => push("error", args),
      debug: (...args: unknown[]) => push("debug", args),
      dir: (...args: unknown[]) => push("dir", args),
      table: (...args: unknown[]) => push("table", args),
    };
    try {
      await options.executeBundle(code, {
        console: sandboxConsole,
        runtimeFiles: options.getRuntimeFiles(),
        signal: attempt.signal,
      });
      if (!generation.isCurrent()) return;
    } catch (error) {
      push("error", [error]);
    }
  } catch (error) {
    if (!attempt.isCurrent() || !generation.isCurrent()) return;
    if (await options.compiler.recoverTerminalWorker(error, generation)) return;
    push("error", [error]);
  } finally {
    // The attempt stays current: the program's timers still print.
    if (attempt.isCurrent()) options.setExecuting(false);
  }
}
