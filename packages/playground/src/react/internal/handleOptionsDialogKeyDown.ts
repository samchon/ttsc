import type { ITransformOptions } from "../../structures/ITransformOptions";

/** CSS selector matching focusable controls inside `OptionsPanel`. */
const OPTIONS_DIALOG_FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** CSS selector matching the initial auto-focus control inside `OptionsPanel`. */
const OPTIONS_DIALOG_INITIAL_FOCUS_SELECTOR =
  'button, input, [tabindex]:not([tabindex="-1"])';

/**
 * Container subset queried for modal focus management.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors HTMLElement querySelectorAll and querySelector for modal focus lookup without requiring DOM nodes in tests.
 * @evidence contracts/common.md#clear-and-simple-design Minimal two-method structural contract shared by focus-trap and initial-focus helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production passes the real dialog div; tests pass plain doubles without monkey-patching globals.
 * @evidence contracts/common.md#meaningful-documentation Native prose states container role under the documentation skill.
 */
export interface IDialogFocusContainer {
  /**
   * Query all matching focusable descendants inside the dialog.
   *
   * @evidence contracts/common.md#principled-implementation Delegates to standard selector querying for Tab focus-trap order.
   * @evidence contracts/common.md#clear-and-simple-design Narrow structural method for collectDialogFocusables.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reads real DOM order without hardcoding element counts.
   * @evidence contracts/common.md#meaningful-documentation Native prose states query role under the documentation skill.
   */
  querySelectorAll(selector: string): Iterable<IDialogFocusable>;

  /**
   * Query the first matching focusable descendant inside the dialog.
   *
   * @evidence contracts/common.md#principled-implementation Delegates to standard selector querying for initial dialog focus.
   * @evidence contracts/common.md#clear-and-simple-design Narrow structural method for focusFirstDialogControl.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses standard selector lookup without mutating tab order.
   * @evidence contracts/common.md#meaningful-documentation Native prose states initial-focus lookup under the documentation skill.
   */
  querySelector(selector: string): IDialogFocusable | null;
}

/**
 * Focusable control contract consumed by {@link handleOptionsDialogKeyDown}.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors HTMLElement.focus without requiring DOM nodes in unit tests.
 * @evidence contracts/common.md#clear-and-simple-design One method isolates focus transfer from dialog keyboard decisions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production passes real DOM elements returned by querySelectorAll; tests pass plain doubles.
 * @evidence contracts/common.md#meaningful-documentation Native prose states interface role under the documentation skill.
 */
export interface IDialogFocusable {
  /**
   * Move keyboard focus to this control.
   *
   * @evidence contracts/common.md#principled-implementation Delegates directly to the element's focus method.
   * @evidence contracts/common.md#clear-and-simple-design Narrow single-method capability for focus-trap wrapping.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses native focus without mutating DOM tab order.
   * @evidence contracts/common.md#meaningful-documentation Native prose states focus action under the documentation skill.
   */
  focus(): void;
}

/**
 * Keyboard event fields consumed by {@link handleOptionsDialogKeyDown}.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors the exact KeyboardEvent key, shiftKey and preventDefault members used by modal Escape and Tab focus trapping.
 * @evidence contracts/common.md#clear-and-simple-design Decouples dialog keyboard logic from browser KeyboardEvent construction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Calls preventDefault only when Escape closes or Tab wraps across dialog boundaries.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the inspected event properties under the documentation skill.
 */
export interface IOptionsDialogKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;

  /**
   * Suppress default browser key handling when the dialog handles the key.
   *
   * @evidence contracts/common.md#principled-implementation Prevents Escape propagation or focus escape outside the modal dialog.
   * @evidence contracts/common.md#clear-and-simple-design Narrow callback mirroring KeyboardEvent.preventDefault.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never called for ordinary Tab movement inside the dialog or unrelated keys.
   * @evidence contracts/common.md#meaningful-documentation Native prose states prevention boundary under the documentation skill.
   */
  preventDefault(): void;
}

/**
 * Handle Escape closing and Tab / Shift+Tab focus wrapping inside
 * `OptionsPanel`. Returns `true` when the key event was intercepted.
 *
 * @evidence contracts/common.md#principled-implementation Escape always prevents default and closes; Tab wraps from last to first and Shift+Tab wraps from first to last when focusables exist.
 * @evidence contracts/common.md#clear-and-simple-design Pure focus-trap state transition extracted from OptionsPanel's window keydown effect.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Leaves interior Tab movement and non-Escape/Tab keys untouched.
 * @evidence contracts/common.md#meaningful-documentation Native prose states Escape, Tab-wrap and return semantics under the documentation skill.
 */
export function handleOptionsDialogKeyDown(
  event: IOptionsDialogKeyEvent,
  focusables: readonly IDialogFocusable[],
  activeElement: unknown,
  onClose: () => void,
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return true;
  }
  if (event.key !== "Tab" || focusables.length === 0) return false;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (event.shiftKey && activeElement === first) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && activeElement === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/**
 * Toggle one boolean flag in `options` without mutating the input record.
 *
 * @evidence contracts/common.md#principled-implementation Returns a shallow copy with `options[key]` inverted while preserving all other transform options.
 * @evidence contracts/common.md#clear-and-simple-design Pure option update extracted from OptionsPanel's checkbox handler.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Handles every site-defined toggle uniformly without hardcoded flag names.
 * @evidence contracts/common.md#meaningful-documentation Native prose states immutable toggle semantics under the documentation skill.
 */
export function toggleTransformOption(
  options: ITransformOptions,
  key: string,
): ITransformOptions {
  return { ...options, [key]: !options[key] };
}

/**
 * Collect focusable controls inside `container` in document order, returning an
 * empty list when the container ref is null.
 *
 * @evidence contracts/common.md#principled-implementation Queries the modal focusable selector and materializes an array safely for null or mounted containers.
 * @evidence contracts/common.md#clear-and-simple-design Centralizes modal focusable selector ownership beside handleOptionsDialogKeyDown.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns real queried controls without fabricating focus targets.
 * @evidence contracts/common.md#meaningful-documentation Native prose states null handling and selector ownership under the documentation skill.
 */
export function collectDialogFocusables(
  container: Pick<IDialogFocusContainer, "querySelectorAll"> | null,
): IDialogFocusable[] {
  return container
    ? Array.from(container.querySelectorAll(OPTIONS_DIALOG_FOCUSABLE_SELECTOR))
    : [];
}

/**
 * Move focus to the first interactive control inside `container` when present.
 *
 * @evidence contracts/common.md#principled-implementation Queries the initial-focus selector and focuses the first control if mounted.
 * @evidence contracts/common.md#clear-and-simple-design Keeps initial dialog focus policy beside focus-trap helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Safely no-ops when the dialog or controls are absent.
 * @evidence contracts/common.md#meaningful-documentation Native prose states initial focus behavior under the documentation skill.
 */
export function focusFirstDialogControl(
  container: Pick<IDialogFocusContainer, "querySelector"> | null,
): boolean {
  const control = container?.querySelector(
    OPTIONS_DIALOG_INITIAL_FOCUS_SELECTOR,
  );
  if (!control) return false;
  control.focus();
  return true;
}
