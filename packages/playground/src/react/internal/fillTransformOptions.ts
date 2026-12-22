import type { ITransformOptions } from "../../structures/ITransformOptions";

/**
 * Write out the built-in options that a record leaves to their defaults.
 *
 * The worker runs typia and lint unless they are false, while a checkbox reads a
 * missing key as off. A complete record gives both the same answer.
 *
 * @evidence contracts/common.md#principled-implementation An omitted or undefined flag takes its documented default of true, and every other key passes through unchanged.
 * @evidence contracts/common.md#clear-and-simple-design The defaults are applied once, where the shell takes its initial state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only documented defaults are filled; a site's own missing flag stays missing.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains which two readers disagreed.
 */
export function fillTransformOptions(
  options: ITransformOptions = {},
): ITransformOptions {
  return {
    ...options,
    typia: options.typia ?? true,
    lint: options.lint ?? true,
  };
}
