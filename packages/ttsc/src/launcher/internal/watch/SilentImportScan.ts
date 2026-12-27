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
 * members are visited only when they moved, each source keeps which of its
 * imports no member answers, and the text stands until a source names others
 * (samchon/ttsc#2903). Of a checked source whose imports are all reported
 * nothing is kept. A byte scan can answer for it without decoding the text
 * (samchon/ttsc#2895). Resuming checks releases its bindings
 * (samchon/ttsc#3069).
 *
 * Moving the same name to another source can change where the compiler looks.
 * The scan keeps a key grouping unanswered names by importing file alongside
 * the list of names (samchon/ttsc#3072). Where a match could be prose, the key
 * also keeps the prefix through its attributes (#3360, #3541). The loader can
 * resolve tslib even when the checker needs no helper, so it counts as an
 * import for effects.
 *
 * @evidence contracts/common.md#principled-implementation Every unanswered name stays associated with its importing file and the context that can turn a speculative name into a real import.
 * @evidence contracts/common.md#clear-and-simple-design One pass produces the list of names and the lookup key. `UnresolvedImportWatch` owns the question and the places.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts JSON preserves the boundaries of paths and names. No search location is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose explains which imports stay silent and why the lookup key includes each source.
 * @evidence contracts/portability.md#os-neutral-implementation The key keeps each native path as given. `SourceImports` resolves the specifiers.
 * @evidence contracts/performance.md#efficient-algorithms One pass over each scanned source. A manifest notification revisits the current imports without reading their sources again.
 * @evidence contracts/performance.md#reuse-equivalent-work Successful readings serve the same fingerprint until a policy change needs bindings that were released. A new membership reuses the readings and answers the imports again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The scan holds one buffer, current membership and specifiers, and one list and lookup key for the latest answer. A scan releases its manifest readings.
 */
export class SilentImportScan {
  /** Where each source is read to; nearly every one fits. */
  private readonly buffer = Buffer.allocUnsafeSlow(64 * 1024);
  private files: ReadonlyMap<string, string> | undefined;
  private index: ReturnType<typeof SourceImports.index> | undefined;
  private revisit = false;
  private jsx: string | undefined;
  private redirected: ReturnType<typeof SourceImports.redirects>;
  private sources = new Map<string, Source>();
  /** The last answer, while no source stands for other imports. */
  private text: string | undefined;
  private lookups = "";
  private paths: string[] = [];

  /** Exact path candidates whose diagnostics the compiler can skip (#3558). */
  public get referenceFiles(): readonly string[] {
    return this.paths;
  }

  /** Unanswered names grouped by importing file and candidate context. */
  public get lookupKey(): string {
    return this.lookups;
  }

  /**
   * Recheck package entries on the next scan even if the Program kept the same
   * files. A manifest can move an export between two existing files (#3071).
   *
   * @evidence contracts/common.md#principled-implementation The source imports and membership remain valid when only a manifest changes.
   * @evidence contracts/common.md#clear-and-simple-design A flag defers the work until the next scan.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No timestamp decides whether a manifest moved.
   * @evidence contracts/common.md#meaningful-documentation The summary explains why the member list alone cannot certify an entry.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted here.
   * @evidence contracts/performance.md#efficient-algorithms Constant work per notification.
   * @evidence contracts/performance.md#reuse-equivalent-work Several events share one scan and its manifest readings.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No event is kept.
   */
  public manifestChanged(): void {
    this.revisit = true;
  }

  /**
   * The unanswered silent imports of the Program.
   *
   * @param files The members by key. The same map stands for the same members.
   * @param fingerprintOf What stands for a member's bytes, as last observed.
   * @param unchecked Whether no import of a source is reported when it finds no
   *   declarations.
   * @param jsx The runtime JSX imports without naming it.
   * @param redirected The selection's rules, absent for ordinary lookups.
   * @returns Equal texts for equal imports; empty for none.
   * @evidence contracts/common.md#principled-implementation Sources outside `node_modules` are read as they are; one written meanwhile gets another fingerprint and is read again.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the sources collects what each still misses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing now and is read again.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each answer decides.
   * @evidence contracts/portability.md#os-neutral-implementation Members are native paths.
   * @evidence contracts/performance.md#efficient-algorithms One visit per source. Stable sources reuse their answers until membership, policy or a manifest changes.
   * @evidence contracts/performance.md#reuse-equivalent-work A change in lookup rules rechecks retained imports even with the same files. An unchanged fingerprint and check policy reuse successful readings.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Departed members are dropped with the former map.
   */
  public read(
    files: ReadonlyMap<string, string>,
    fingerprintOf: (key: string) => string | undefined,
    unchecked: (file: string) => boolean,
    jsx?: string,
    redirected?: ReturnType<typeof SourceImports.redirects>,
  ): string {
    if (this.files !== files) this.admit(files);
    const helpersChanged = this.redirected?.helpers !== redirected?.helpers;
    if (this.redirected !== redirected) {
      this.redirected = redirected;
      this.revisit = true;
    }
    const runtimeChanged = this.jsx !== jsx;
    const revisitRuntime = runtimeChanged || (this.revisit && !!jsx);
    if (this.revisit || runtimeChanged) this.text = undefined;
    this.jsx = jsx;
    try {
      // Every source is visited for every edit, so a visit creates no object.
      this.sources.forEach((source) => {
        if (helpersChanged) source.plain = undefined;
        if (
          (this.revisit && source.imports !== undefined) ||
          (revisitRuntime && MARKUP.test(source.file))
        )
          source.names = undefined;
        if (this.renamed(source, fingerprintOf(source.key), unchecked))
          this.text = undefined;
      });
      const text = (this.text ??= this.compose());
      this.revisit = false;
      return text;
    } finally {
      // The membership can outlive every import it has answered (#3071).
      if (this.index !== undefined) this.index.readings = undefined;
    }
  }

  /** Whether a source now stands for other silent imports than before. */
  private renamed(
    source: Source,
    fingerprint: string | undefined,
    unchecked: (file: string) => boolean,
  ): boolean {
    const { file, names, silent } = source;
    const context = source.imports?.context;
    const asked = unchecked(file);
    const moved =
      source.plain === undefined ||
      !fingerprint ||
      source.imports?.missing === true ||
      source.fingerprint !== fingerprint;
    if (moved) {
      source.fingerprint = fingerprint;
      source.imports = undefined;
      source.names = undefined;
      source.plain =
        !asked &&
        !this.redirected?.helpers &&
        SourceImports.plain(file, this.buffer);
    } else if (asked) source.plain = false;
    const imports = source.plain
      ? undefined
      : (source.imports ??= SourceImports.read(file, this.redirected?.helpers));
    source.silent = asked || imports?.suppressed === true;
    if (!moved && names !== undefined && silent === source.silent) return false;
    // A full read can prove the same thing as the byte scan, including after
    // checking resumes. A failed read must still be retried.
    if (
      !source.silent &&
      imports?.effects.length === 0 &&
      !imports.jsx &&
      !imports.byFormat &&
      !imports.missing
    ) {
      source.plain = true;
      source.imports = undefined;
    }
    source.paths = undefined;
    // The loader can import the runtime even when no tag is checked.
    const runtime = SourceImports.runtime(file, this.jsx);
    if (source.plain || imports === undefined)
      source.names = runtime ? this.unanswered(file, [runtime]) : NOTHING;
    else {
      const all = [...imports.effects];
      if (imports.byFormat && SourceImports.moduleScope(this.answers(), file))
        all.push("tslib");
      if (source.silent) for (const name of imports.bindings) all.push(name);
      if (runtime) all.push(runtime);
      if (imports.jsx && MARKUP.test(file)) {
        const runtimes = this.jsx?.endsWith("/jsx-dev-runtime")
          ? imports.jsx.dev
          : imports.jsx.standard;
        for (const name of runtimes) all.push(name);
      }
      source.names = this.unanswered(
        file,
        all,
        runtime ? undefined : imports.mode,
      );
      if (source.silent && imports.directives) {
        const paths: string[] = [];
        const directives = SourceImports.unresolved(
          imports.directives,
          this.answers(),
          this.redirected,
          paths,
        );
        source.names = [...source.names, ...directives];
        if (paths.length) source.paths = paths;
      }
    }
    return (
      silent !== source.silent ||
      (source.names.length !== 0 && context !== source.imports?.context) ||
      names?.length !== source.names.length ||
      names.some((name, index) => name !== source.names![index])
    );
  }

  /** What all sources leave unanswered, as one text. */
  private compose(): string {
    const names = new Set<string>();
    const paths = new Set<string>();
    const groups: string[] = [];
    for (const source of this.sources.values()) {
      const imports = source.names!;
      if (imports.length === 0) continue;
      for (const name of imports) names.add(name);
      if (source.paths) for (const file of source.paths) paths.add(file);
      const unique =
        imports.length === 1 ? imports : [...new Set(imports)].sort();
      const context = source.imports?.context;
      groups.push(
        JSON.stringify(
          context === undefined
            ? [source.file, unique]
            : [source.file, unique, context],
        ),
      );
    }
    this.lookups = groups.sort().join("\n");
    this.paths = [...paths];
    return [...names].sort().join("\n");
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
              plain: known.plain,
            }
          : { file, key },
      );
    });
    this.files = files;
    this.index = undefined;
    this.sources = sources;
    this.text = undefined;
  }

  private answers(): ReturnType<typeof SourceImports.index> {
    return (this.index ??= SourceImports.index(this.files!.values()));
  }

  /** Those no member answers. */
  private unanswered(
    file: string,
    specifiers: readonly string[],
    mode?: ReturnType<typeof SourceImports.read>["mode"],
  ): readonly string[] {
    if (specifiers.length === 0) return specifiers;
    const index = this.answers();
    return specifiers.filter(
      (specifier) =>
        !SourceImports.answered(index, specifier, file, this.redirected, mode),
    );
  }
}

/** One source outside `node_modules`. */
type Source = {
  file: string;
  /** What stood for its bytes when it was read. */
  fingerprint?: string;
  /** What it names, once its text was needed. */
  imports?: ReturnType<typeof SourceImports.read>;
  /** Its member's key. */
  key: string;
  /** Its silent imports no member answers, once they were asked for. */
  names?: readonly string[];
  /** Files missing from unchecked path references. */
  paths?: readonly string[];
  /** Whether a check reports each of its imports, once it was read. */
  plain?: boolean;
  /** Whether its bindings are silent as well as its imports for effects. */
  silent?: boolean;
};

// TypeScript-Go's fileloader.go adds the JSX runtime to JavaScript inputs
// and TSX. A pragma can select the runtime even without a project JSX mode.
const MARKUP = /\.(?:[cm]?jsx?|tsx)$/i;

/** What every plain source leaves unanswered. */
const NOTHING: readonly string[] = [];

const SOURCE = /\.[cm]?[jt]sx?$/i;

/** A folder in the middle of a native path, compared without splitting it. */
const INSTALLED = `${path.sep}node_modules${path.sep}`;
