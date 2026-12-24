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
 * It runs after every build, and an edit moves one source of thousands. So the
 * members are visited only when they moved, and each source keeps which of its
 * imports no member answers (samchon/ttsc#2903).
 *
 * @evidence contracts/common.md#principled-implementation Whatever no member plainly answers is left to the compiler's resolution.
 * @evidence contracts/common.md#clear-and-simple-design The scan yields one comparable text; `UnresolvedImportWatch` owns the question and the places.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states which imports stay silent, who decides about them and what an edit costs.
 * @evidence contracts/portability.md#os-neutral-implementation Members are native paths, and `SourceImports` resolves the specifiers.
 * @evidence contracts/performance.md#efficient-algorithms One pass over each scanned text and one answer per import of a moved source.
 * @evidence contracts/performance.md#reuse-equivalent-work A source is read again only when its fingerprint moved, and its imports are answered again only then or for other members.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the specifiers of present members are kept, not their text.
 */
export class SilentImportScan {
  private files: ReadonlyMap<string, string> | undefined;
  private index: ReturnType<typeof SourceImports.index> | undefined;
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
   * @evidence contracts/common.md#clear-and-simple-design One pass over the sources collects what each still misses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing now and is read again.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each answer decides.
   * @evidence contracts/portability.md#os-neutral-implementation Members are native paths.
   * @evidence contracts/performance.md#efficient-algorithms One visit per source, which reads and answers nothing for an unmoved one.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged fingerprints keep their specifiers and the answers to them.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Departed members are dropped with the former map.
   */
  public read(
    files: ReadonlyMap<string, string>,
    fingerprintOf: (key: string) => string | undefined,
    unchecked: (file: string) => boolean,
    jsx?: string,
  ): string {
    if (this.files !== files) this.admit(files);
    const silent = new Set<string>();
    let markup = false;
    for (const source of this.sources.values()) {
      const { file, key } = source;
      const fingerprint = fingerprintOf(key);
      if (
        source.imports === undefined ||
        fingerprint === undefined ||
        source.fingerprint !== fingerprint
      ) {
        source.fingerprint = fingerprint;
        source.imports = SourceImports.read(file);
        source.bindings = undefined;
        source.effects = undefined;
      }
      source.effects ??= this.unanswered(source.imports.effects);
      for (const specifier of source.effects) silent.add(specifier);
      if (!source.imports.suppressed && !unchecked(file)) continue;
      source.bindings ??= this.unanswered(source.imports.bindings);
      for (const specifier of source.bindings) silent.add(specifier);
      markup ||= /x$/i.test(file);
    }
    if (markup && jsx !== undefined)
      for (const specifier of this.unanswered([jsx])) silent.add(specifier);
    return [...silent].sort().join("\n");
  }

  /** Take other members, whose sources keep what was read of them. */
  private admit(files: ReadonlyMap<string, string>): void {
    const sources = new Map<string, Source>();
    files.forEach((file, key) => {
      if (!SOURCE.test(file) || file.includes(INSTALLED)) return;
      const known = this.sources.get(key);
      sources.set(
        key,
        known?.file === file
          ? {
              file,
              fingerprint: known.fingerprint,
              imports: known.imports,
              key,
            }
          : { file, key },
      );
    });
    this.files = files;
    this.index = undefined;
    this.sources = sources;
  }

  /** Those no member answers. */
  private unanswered(specifiers: readonly string[]): readonly string[] {
    if (specifiers.length === 0) return specifiers;
    const index = (this.index ??= SourceImports.index(this.files!.values()));
    return specifiers.filter(
      (specifier) => !SourceImports.answered(index, specifier),
    );
  }
}

/** One source outside `node_modules`. */
type Source = {
  /** Its bindings no member answers, once a build asked for them. */
  bindings?: readonly string[];
  /** Its imports for effects no member answers. */
  effects?: readonly string[];
  file: string;
  /** What stood for its bytes when it was read. */
  fingerprint?: string;
  /** What it named, once it was read. */
  imports?: ReturnType<typeof SourceImports.read>;
  /** Its member's key. */
  key: string;
};

const SOURCE = /\.[cm]?[jt]sx?$/i;

/** A folder in the middle of a native path, compared without splitting it. */
const INSTALLED = `${path.sep}node_modules${path.sep}`;
