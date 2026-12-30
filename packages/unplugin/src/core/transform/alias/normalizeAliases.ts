import type { TtscDeclaredAlias } from "./TtscDeclaredAlias";

/**
 * Collect the host's declared aliases without deciding which of them can be
 * expressed as `paths`.
 *
 * That decision belongs to `createAliasPaths` alone. It used to be split: this
 * function's type guard required a string `find` and dropped Vite's `RegExp`
 * form before `createAliasPaths` ever saw it, which left `createAliasPaths`'s
 * own non-string branch unreachable and put the drop somewhere nothing could
 * report it (samchon/ttsc#1315).
 *
 * An entry whose `find` is neither a string nor a `RegExp` is dropped here,
 * since Vite matches a specifier with nothing else. A pattern of another realm
 * is no `RegExp` for Vite either, which tests it with `instanceof`.
 *
 * @evidence contracts/common.md#principled-implementation Array entries retain each find that Vite can match, a string or a RegExp, with a string replacement, while object entries become string declarations; representability is deliberately deferred to translation.
 * @evidence contracts/common.md#clear-and-simple-design Shape normalization has one guard and one object conversion, without interpreting regex or filesystem path meaning.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A string-only find guard cannot silently delete regex declarations before the responsible translator sees them.
 * @evidence contracts/common.md#meaningful-documentation The native paragraphs explain responsibility separation and the earlier unreachable-regex failure that motivates it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Performs no filesystem, path or process operation of its own.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Array input filters N entries while retaining original alias objects.
 *   Object input materializes N own entries, filters string replacements and
 *   maps survivors to new declarations; temporary tuples/output follow N.
 *   Property-access work remains with the supplied objects.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This one shape conversion coordinates no cross-call work; representability
 *   and output translation reuse belong to the translator and its consumers.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own.
 */
export function normalizeAliases(aliases: unknown): TtscDeclaredAlias[] {
  if (Array.isArray(aliases)) {
    return aliases.filter(isDeclaredAlias);
  }
  if (typeof aliases === "object" && aliases !== null) {
    return Object.entries(aliases)
      .filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      )
      .map(([find, replacement]) => ({ find, replacement }));
  }
  return [];
}

function isDeclaredAlias(value: unknown): value is TtscDeclaredAlias {
  return (
    typeof value === "object" &&
    value !== null &&
    "find" in value &&
    (typeof value.find === "string" || value.find instanceof RegExp) &&
    "replacement" in value &&
    typeof value.replacement === "string"
  );
}
