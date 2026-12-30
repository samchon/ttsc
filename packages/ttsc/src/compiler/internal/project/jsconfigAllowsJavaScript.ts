import path from "node:path";

/**
 * Whether a config allows JavaScript by its name alone.
 *
 * TypeScript-Go starts the options of every config named `jsconfig.json` with
 * `allowJs: true`, also of a base and of one that extends another config. A
 * file that does not declare the option therefore overrides what it inherits
 * (samchon/ttsc#3840). A declared `null` resets the option only where options
 * are merged. The project's own config without a base merges nothing and keeps
 * the default.
 *
 * @param file The config's lexical path.
 * @param declared The config's own `allowJs`, undefined when it has none.
 * @param merges Whether the options of the config are merged with others:
 *   because it extends a config, or because it is a base itself.
 * @evidence contracts/common.md#principled-implementation The answers follow getDefaultCompilerOptions and mergeCompilerOptions of TypeScript-Go: a missing option takes the default, null counts only in a merge, and any other value stands.
 * @evidence contracts/common.md#clear-and-simple-design One predicate owns the default. Each reader owns how it learns of a merge.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the exact file name that the compiler tests selects the default, so `jsconfig.base.json` gets none.
 * @evidence contracts/common.md#meaningful-documentation The prose states where the default applies and why null differs between a merged and a single config.
 * @evidence contracts/portability.md#os-neutral-implementation The host's path API takes the base name, and the name is compared as it is written on every system.
 * @evidence contracts/performance.md#efficient-algorithms One name comparison ends the answer for every other config.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-time predicate over supplied values shares no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains no state and acquires no handle.
 */
export function jsconfigAllowsJavaScript(
  file: string,
  declared: unknown,
  merges: boolean,
): boolean {
  if (path.basename(file) !== "jsconfig.json") return false;
  return declared === undefined || (declared === null && !merges);
}
