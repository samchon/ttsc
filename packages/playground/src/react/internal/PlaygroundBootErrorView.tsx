import { describeBootError } from "./describeBootError";

/**
 * Props for {@link PlaygroundBootErrorView}.
 *
 * @evidence contracts/common.md#principled-implementation Carries the deciding boot error and retry callback without coupling to shell state.
 * @evidence contracts/common.md#clear-and-simple-design Narrow two-prop interface keeps boot failure presentation purely declarative.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Displays the actual formatted boot error without fabricating fallback status.
 * @evidence contracts/common.md#meaningful-documentation Native prose states prop ownership under the documentation skill.
 */
export interface IPlaygroundBootErrorViewProps {
  /** Terminal boot or runtime error shown to the user. */
  error: unknown;

  /**
   * Retry booting the compiler Worker.
   *
   * @evidence contracts/common.md#principled-implementation Invokes the shell's generation-fenced retryBoot handler when the user clicks Retry.
   * @evidence contracts/common.md#clear-and-simple-design Keeps Worker reset logic outside presentation markup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Triggers real Worker replacement rather than hiding the error banner.
   * @evidence contracts/common.md#meaningful-documentation Native prose states retry callback role under the documentation skill.
   */
  onRetry: () => void;
}

/**
 * Render the terminal boot-failure screen with the formatted error message and
 * Retry action.
 *
 * @evidence contracts/common.md#principled-implementation Formats the deciding error via describeBootError and wires Retry directly to onRetry.
 * @evidence contracts/common.md#clear-and-simple-design Pure presentational view extracted from PlaygroundShell so boot-failure rendering is independently SSR-testable.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Displays real error details without masking terminal boot failures.
 * @evidence contracts/common.md#meaningful-documentation Native prose states presentation role under the documentation skill.
 */
export function PlaygroundBootErrorView({
  error,
  onRetry,
}: IPlaygroundBootErrorViewProps) {
  return (
    <div className="flex h-screen w-full flex-col items-center justify-center gap-5 bg-[#f7fbff] px-6 text-center text-[#102a43]">
      <span className="text-red-400 text-3xl">⚠</span>
      <h1 className="text-lg font-mono">Playground failed to boot.</h1>
      <pre className="max-w-xl whitespace-pre-wrap break-words font-mono text-[12px] text-slate-500">
        {describeBootError(error)}
      </pre>
      <button
        onClick={onRetry}
        className="rounded-md bg-[#3178c6] px-5 py-2 font-mono text-xs text-white shadow-[0_8px_22px_rgba(49,120,198,0.24)] transition-colors hover:bg-[#235a97]"
      >
        Retry
      </button>
    </div>
  );
}
