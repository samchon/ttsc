import type { ICompilerService } from "../../structures/ICompilerService";
import type { ITransformOptions } from "../../structures/ITransformOptions";

/**
 * Keyboard event fields inspected by {@link handlePlaygroundShortcut}.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors the exact KeyboardEvent modifier, key and cancellation fields read by playground shortcuts.
 * @evidence contracts/common.md#clear-and-simple-design Keeps shortcut routing independent of browser KeyboardEvent construction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Prevents default browser behavior only for recognized shortcut combinations.
 * @evidence contracts/common.md#meaningful-documentation Native prose states inspected event fields under the documentation skill.
 */
export interface IPlaygroundShortcutEvent {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly key: string;

  /**
   * Suppress the browser's default shortcut action when handled.
   *
   * @evidence contracts/common.md#principled-implementation Invoked only when a recognized playground shortcut matches the key event.
   * @evidence contracts/common.md#clear-and-simple-design Narrow callback mirroring KeyboardEvent.preventDefault without DOM coupling.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unmatched keys leave default browser handling untouched.
   * @evidence contracts/common.md#meaningful-documentation Native prose states suppression timing under the documentation skill.
   */
  preventDefault(): void;
}

/**
 * Action callbacks dispatched by {@link handlePlaygroundShortcut}.
 *
 * @evidence contracts/common.md#principled-implementation Maps each recognized Cmd/Ctrl shortcut to its explicit shell command.
 * @evidence contracts/common.md#clear-and-simple-design Separates keyboard dispatch from React hooks and DOM selectors.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Absent execute callback leaves Cmd/Ctrl+Enter unhandled.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains optional execute handling under the documentation skill.
 */
export interface IPlaygroundShortcutActions {
  /**
   * Trigger execution on Cmd/Ctrl+Enter when execution is enabled.
   *
   * @evidence contracts/common.md#principled-implementation Optional callback matches PlaygroundShell's optional executeBundle prop.
   * @evidence contracts/common.md#clear-and-simple-design Keeps execution triggering decoupled from DOM key listeners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Omitted callback prevents hijacking Cmd/Ctrl+Enter when execution is disabled.
   * @evidence contracts/common.md#meaningful-documentation Native prose states shortcut binding under the documentation skill.
   */
  onExecute?: () => void;

  /**
   * Trigger share-link encoding and copy on Cmd/Ctrl+S.
   *
   * @evidence contracts/common.md#principled-implementation Invokes the stable share handler while suppressing the browser Save Page dialog.
   * @evidence contracts/common.md#clear-and-simple-design Decouples shortcut dispatch from share session state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Dispatches directly to the real share action.
   * @evidence contracts/common.md#meaningful-documentation Native prose states shortcut binding under the documentation skill.
   */
  onShare: () => void;

  /**
   * Toggle the examples menu on Cmd/Ctrl+K.
   *
   * @evidence contracts/common.md#principled-implementation Triggers menu toggle while suppressing browser address-bar search shortcut.
   * @evidence contracts/common.md#clear-and-simple-design Keeps DOM button query at the PlaygroundShell boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Dispatches directly without mutating global keyboard state.
   * @evidence contracts/common.md#meaningful-documentation Native prose states shortcut binding under the documentation skill.
   */
  onToggleExamples: () => void;
}

/**
 * Route Cmd/Ctrl keyboard shortcuts (`Enter`, `S`, `K`) to playground actions.
 * Returns `true` when the event matched a shortcut and was handled.
 *
 * @evidence contracts/common.md#principled-implementation Checks Cmd/Ctrl modifier first, matches case-insensitively on letter keys and calls preventDefault before invoking the matching action.
 * @evidence contracts/common.md#clear-and-simple-design Pure shortcut router testable without window or DOM KeyboardEvent instances.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ignores unmodified keys and skips Cmd/Ctrl+Enter when execution is disabled.
 * @evidence contracts/common.md#meaningful-documentation Native prose states handled shortcuts and return meaning under the documentation skill.
 */
export function handlePlaygroundShortcut(
  event: IPlaygroundShortcutEvent,
  actions: IPlaygroundShortcutActions,
): boolean {
  if (!event.metaKey && !event.ctrlKey) return false;
  if (event.key === "Enter" && actions.onExecute) {
    event.preventDefault();
    actions.onExecute();
    return true;
  }
  const lower = event.key.toLowerCase();
  if (lower === "s") {
    event.preventDefault();
    actions.onShare();
    return true;
  }
  if (lower === "k") {
    event.preventDefault();
    actions.onToggleExamples();
    return true;
  }
  return false;
}

/**
 * Format a compile result for display in `ResultViewer`.
 *
 * @evidence contracts/common.md#principled-implementation Maps null to empty text, error payloads to formatted JSON (falling back to String for non-JSON values) and success/failure results to their emitted text.
 * @evidence contracts/common.md#clear-and-simple-design Pure display projection extracted from PlaygroundShell JSX.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Displays actual error or emit values without fabricating output.
 * @evidence contracts/common.md#meaningful-documentation Native prose states all three output cases under the documentation skill.
 */
export function formatPlaygroundResultValue(
  result: ICompilerService.IResult | null,
): string {
  if (result === null) return "";
  if (result.type === "error") {
    return JSON.stringify(result.value, null, 2) ?? String(result.value);
  }
  return result.value;
}

/**
 * Default caption shown above the compiled JavaScript output pane.
 *
 * @evidence contracts/common.md#principled-implementation Returns the default playground output filename when the site provides no custom caption.
 * @evidence contracts/common.md#clear-and-simple-design Shared default callback keeping PlaygroundShell props declarative.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the documented default entry output path rather than consumer names.
 * @evidence contracts/common.md#meaningful-documentation Native prose states default caption role under the documentation skill.
 */
export function defaultResultCaption(_options: ITransformOptions): string {
  return "dist/playground.js";
}
