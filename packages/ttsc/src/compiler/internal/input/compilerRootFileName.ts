/**
 * Whether the compiler's `include` expansion can select a file by its name.
 *
 * The expansion walks each include base and keeps a file only when its name
 * ends with a supported extension (`getFileNamesFromConfigSpecs` and
 * `GetSupportedExtensions` in `internal/tsoptions/tsconfigparsing.go` of the
 * pinned TypeScript-Go, the same for both supported compiler versions). The
 * suffix test is `tspath.FileExtensionIs`: case-sensitive, and the name must be
 * longer than the extension. The supported extensions are:
 *
 * - `.ts`, `.tsx`, `.d.ts`, `.cts`, `.d.cts`, `.mts` and `.d.mts`, always;
 * - `.js`, `.jsx`, `.cjs` and `.mjs` while `allowJs` is in effect: `allowJs`, or
 *   `checkJs` when `allowJs` is unset, where a `jsconfig.json` sets `allowJs`
 *   by default unless it writes another value;
 * - `.json` while `resolveJsonModule` is in effect and an `include` pattern
 *   itself ends in `.json`, which only such a pattern then selects.
 *
 * The compiler discards a host's extra extensions, so no other name is ever
 * selected. Whether a file with such a name is selected still depends on the
 * patterns, `exclude` and the default exclude; this answers only whether its
 * name rules it out, so a walk that looks for root files can skip every other
 * name.
 *
 * @param fileName The file's name or path; only its ending is read.
 * @param options The effective options the selection depends on.
 * @param options.allowJs Whether `allowJs` is in effect, a `jsconfig.json`'s
 *   default included.
 * @param options.json Whether `resolveJsonModule` is in effect and some
 *   `include` pattern ends in `.json`.
 * @returns Whether the expansion can select a file of this name.
 * @evidence contracts/common.md#principled-implementation The extension sets and the suffix test are the pinned compiler's own, read from its source for both supported versions; the caller supplies the effective options the compiler resolves.
 * @evidence contracts/common.md#clear-and-simple-design One pure function over a name and two flags.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No case folding or extra extension is added: the compiler applies neither, and a looser answer would keep a file the compiler never selects.
 * @evidence contracts/common.md#meaningful-documentation The prose names each extension set, the condition that enables it, the source of the rule and what the answer does not decide.
 * @evidence contracts/portability.md#os-neutral-implementation The compiler compares the suffix case-sensitively on every platform, and so does this.
 * @evidence contracts/performance.md#efficient-algorithms At most nine suffix comparisons.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure answer about one name.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function isCompilerRootFileName(
  fileName: string,
  options: { allowJs: boolean; json: boolean },
): boolean {
  const matches = (extension: string): boolean =>
    fileName.length > extension.length && fileName.endsWith(extension);
  return (
    TYPESCRIPT_EXTENSIONS.some(matches) ||
    (options.allowJs && JAVASCRIPT_EXTENSIONS.some(matches)) ||
    (options.json && matches(".json"))
  );
}

/** `tspath.SupportedTSExtensions`; `.d.ts` and its kin end in these too. */
const TYPESCRIPT_EXTENSIONS = [".ts", ".tsx", ".cts", ".mts"] as const;

/** `tspath.SupportedJSExtensions`. */
const JAVASCRIPT_EXTENSIONS = [".js", ".jsx", ".cjs", ".mjs"] as const;
