import type { ITtscCompilerDiagnostic } from "../../../structures/ITtscCompilerDiagnostic";

/**
 * A text that stands for the imports a build could not resolve: equal while the
 * same ones stay unresolved, empty when there is none.
 *
 * The watch compares it and never reads it, so a localized message is as good
 * as an English one. Positions are left out, since an edit above an import
 * moves them.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's codes select the diagnostics; file, code and message together tell one unresolved import from another.
 * @evidence contracts/common.md#clear-and-simple-design One comparable text crosses to the watch thread instead of the diagnostics.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No message is parsed for a path or a name.
 * @evidence contracts/common.md#meaningful-documentation The prose states what equality means and why positions are absent.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are compared as the build spelled them.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the diagnostics and one sort of the selected ones.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal texts let the watch keep what it already knows.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The text belongs to the caller.
 */
export function unresolvedImportsOf(
  diagnostics: readonly ITtscCompilerDiagnostic[],
): string {
  return [
    ...new Set(
      diagnostics
        .filter(({ code }) => UNRESOLVED.has(Number(code)))
        .map(({ code, file, messageText }) =>
          [file ?? "", code, messageText].join("\0"),
        ),
    ),
  ]
    .sort()
    .join("\n");
}

/**
 * What the compiler reports for an import, a type reference or a JSX runtime it
 * found no file for, for a JavaScript module it found no declarations for, for
 * a module augmentation in either case, for a file it found and leaves out
 * because an option is not set, and for a path reference, a `files` entry or a
 * project reference that is missing.
 */
const UNRESOLVED = new Set([
  2307, 2664, 2665, 2688, 2732, 2792, 2834, 2835, 2875, 2882, 6053, 6142, 6231,
  6263, 7016, 7042,
]);
