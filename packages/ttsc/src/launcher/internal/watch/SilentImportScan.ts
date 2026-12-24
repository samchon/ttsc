import path from "node:path";

import { SourceImports } from "../../../compiler/internal/input/SourceImports";

/**
 * Find the imports whose missing declarations the compiler tells nobody.
 *
 * An import that resolves to JavaScript without declarations is an error only
 * under `noImplicitAny`, and never for `import "name"`. A source the compiler
 * does not check reports none of its imports, and a comment can suppress what
 * another one reports (samchon/ttsc#2541). Declarations installed for one later
 * move the Program, so the watch has to ask where they would appear
 * (samchon/ttsc#2449).
 *
 * The scan only decides whether to ask. It names an import unless a member of
 * the Program plainly answers it (`SourceImports`), and the compiler's
 * resolution then tells which of them is untyped or missing.
 *
 * @evidence contracts/common.md#principled-implementation Whatever no member plainly answers is left to the compiler's resolution.
 * @evidence contracts/common.md#clear-and-simple-design The scan yields one comparable text; `UnresolvedImportWatch` owns the question and the places.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states which imports stay silent and who decides about them.
 * @evidence contracts/portability.md#os-neutral-implementation Members are native paths, and `SourceImports` resolves the specifiers.
 * @evidence contracts/performance.md#efficient-algorithms One pass over each scanned text and one lookup per import.
 * @evidence contracts/performance.md#reuse-equivalent-work A source is read again only when its fingerprint moved, and members are indexed once per membership.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the specifiers of present members are kept, not their text.
 */
export class SilentImportScan {
  private answers:
    | {
        files: ReadonlyMap<string, string>;
        index: ReturnType<typeof SourceImports.index>;
      }
    | undefined;
  private sources = new Map<string, Source>();

  /**
   * The unanswered silent imports of the Program.
   *
   * @param files The members by key. The same map stands for the same members.
   * @param fingerprintOf What stands for a member's bytes, as last observed.
   * @param unchecked Whether no import of a source is reported when it finds no
   *   declarations.
   * @param jsx The runtime JSX imports without naming it.
   * @returns Equal texts for equal imports; empty for none.
   * @evidence contracts/common.md#principled-implementation Sources outside `node_modules` are read as they are; one written meanwhile gets another fingerprint and is read again.
   * @evidence contracts/common.md#clear-and-simple-design One pass collects and one filter selects.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing now and is read again.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each answer decides.
   * @evidence contracts/portability.md#os-neutral-implementation Members are native paths.
   * @evidence contracts/performance.md#efficient-algorithms One visit per member, which allocates nothing for an installed one.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged fingerprints keep their specifiers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Departed members are dropped with the former map.
   */
  public read(
    files: ReadonlyMap<string, string>,
    fingerprintOf: (key: string) => string | undefined,
    unchecked: (file: string) => boolean,
    jsx?: string,
  ): string {
    const sources = new Map<string, Source>();
    const imports = new Set<string>();
    for (const [key, file] of files) {
      if (!SOURCE.test(file) || file.includes(INSTALLED)) continue;
      const fingerprint = fingerprintOf(key);
      let source = this.sources.get(key);
      if (source === undefined || source.fingerprint !== fingerprint)
        source = { fingerprint, ...SourceImports.read(file) };
      if (source.fingerprint !== undefined) sources.set(key, source);
      for (const specifier of source.effects) imports.add(specifier);
      if (!source.suppressed && !unchecked(file)) continue;
      for (const specifier of source.bindings) imports.add(specifier);
      if (jsx !== undefined && /x$/i.test(file)) imports.add(jsx);
    }
    this.sources = sources;
    if (imports.size === 0) return "";
    if (this.answers?.files !== files)
      this.answers = { files, index: SourceImports.index(files.values()) };
    const { index } = this.answers;
    return [...imports]
      .filter((specifier) => !SourceImports.answered(index, specifier))
      .sort()
      .join("\n");
  }
}

/** The imports of one source, with what stood for its bytes. */
type Source = ReturnType<typeof SourceImports.read> & {
  fingerprint: string | undefined;
};

const SOURCE = /\.[cm]?[jt]sx?$/i;

/** A folder in the middle of a native path, compared without splitting it. */
const INSTALLED = `${path.sep}node_modules${path.sep}`;
