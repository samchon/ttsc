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
