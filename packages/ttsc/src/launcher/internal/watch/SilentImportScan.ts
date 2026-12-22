import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { readJsonFile } from "../../../compiler/internal/project/readJsonFile";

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
 * the Program plainly answers it, and the compiler's resolution then tells
 * which of them is untyped or missing. Text that merely looks like an import
 * costs one question.
 *
 * @evidence contracts/common.md#principled-implementation An import counts as answered only by a member at its own path or at the entry its package's manifest names; everything else is left to the compiler's resolution.
 * @evidence contracts/common.md#clear-and-simple-design The scan yields one comparable text; `UnresolvedImportWatch` owns the question and the places.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states which imports stay silent and what a false match costs.
 * @evidence contracts/portability.md#os-neutral-implementation Relative specifiers are resolved by the native path functions; another spelling of a member only asks once more.
 * @evidence contracts/performance.md#efficient-algorithms One pass over each scanned text, one lookup per import and one manifest per folder of a silently imported package.
 * @evidence contracts/performance.md#reuse-equivalent-work A source is read again only when its fingerprint moved, and members are indexed and manifests read once per membership.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the specifiers of present members are kept, not their text.
 */
export class SilentImportScan {
  private answers: Answers | undefined;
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
   * @evidence contracts/performance.md#efficient-algorithms One visit per member.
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
      if (!SOURCE.test(file) || isInstalled(file)) continue;
      const fingerprint = fingerprintOf(key);
      let source = this.sources.get(key);
      if (source === undefined || source.fingerprint !== fingerprint)
        source = { fingerprint, ...scan(file) };
      if (source.fingerprint !== undefined) sources.set(key, source);
      for (const specifier of source.effects) imports.add(specifier);
      if (!source.suppressed && !unchecked(file)) continue;
      for (const specifier of source.bindings) imports.add(specifier);
      if (jsx !== undefined && /x$/i.test(file)) imports.add(jsx);
    }
    this.sources = sources;
    if (imports.size === 0) return "";
    if (this.answers?.files !== files) this.answers = index(files);
    const answers = this.answers;
    return [...imports]
      .filter((specifier) =>
        path.isAbsolute(specifier)
          ? !answers.stems.has(stemOf(specifier))
          : !isBuiltin(specifier) && !entryStands(answers, specifier),
      )
      .sort()
      .join("\n");
  }
}

/** The imports of one source, relative ones as absolute paths. */
type Source = {
  /** Those that bind what they import. */
  bindings: readonly string[];
  /** Those imported for their effects alone, silent in every source. */
  effects: readonly string[];
  fingerprint: string | undefined;
  /** Whether a comment may hide the report of an import. */
  suppressed: boolean;
};

/** What the members of one membership answer. */
type Answers = {
  /** Whether the entry each package import names is a member, once asked. */
  entries: Map<string, boolean>;
  files: ReadonlyMap<string, string>;
  /** The folders of each package with a member, by the name it is imported by. */
  packages: ReadonlyMap<string, ReadonlySet<string>>;
  /** The members' paths without extension, and the directories of an index. */
  stems: ReadonlySet<string>;
};

const SOURCE = /\.[cm]?[jt]sx?$/i;

const IMPORT =
  /\b(import|from|require)\s*(\(?)\s*(?:\/\*[^]*?\*\/\s*)*(["'`])([^"'`\r\n]+)\3/g;

const SUPPRESSION = /@ts-(?:expect-error|ignore|nocheck)\b/;

function scan(file: string): Omit<Source, "fingerprint"> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // It left meanwhile; the event that says so moves the membership.
    return { bindings: [], effects: [], suppressed: false };
  }
  const bindings = new Set<string>();
  const effects = new Set<string>();
  for (const [, keyword, call, , specifier] of text.matchAll(IMPORT)) {
    (keyword === "import" && call === "" ? effects : bindings).add(
      /^\.{1,2}(?:\/|$)/.test(specifier!)
        ? path.resolve(path.dirname(file), specifier!)
        : specifier!,
    );
  }
  return {
    bindings: [...bindings],
    effects: [...effects],
    suppressed: SUPPRESSION.test(text),
  };
}

function index(files: ReadonlyMap<string, string>): Answers {
  const packages = new Map<string, Set<string>>();
  const stems = new Set<string>();
  for (const file of files.values()) {
    const stem = stemOf(file);
    stems.add(stem);
    if (path.basename(stem) === "index") stems.add(path.dirname(stem));
    const parts = file.split(path.sep);
    const at = parts.lastIndexOf("node_modules");
    const name = parts[at + 1];
    if (at === -1 || name === undefined) continue;
    const entry = parts[at + 2];
    const scoped = name.startsWith("@");
    if (scoped && entry === undefined) continue;
    const imported =
      name === "@types"
        ? // `@scope/name` is typed by `@types/scope__name`.
          entry!.replace(/^(.+?)__(.+)$/, "@$1/$2")
        : scoped
          ? `${name}/${entry}`
          : name;
    let folders = packages.get(imported);
    if (folders === undefined) packages.set(imported, (folders = new Set()));
    folders.add(parts.slice(0, at + (scoped ? 3 : 2)).join(path.sep));
  }
  return { entries: new Map(), files, packages, stems };
}

/**
 * Whether a member stands where a package puts the entry an import names. A
 * member of another entry says nothing about it (samchon/ttsc#2517).
 */
function entryStands(answers: Answers, specifier: string): boolean {
  let answer = answers.entries.get(specifier);
  if (answer === undefined) {
    const [, name, subpath] = /^((?:@[^/]*\/)?[^/]*)(\/.*)?$/.exec(specifier)!;
    answer = [...(answers.packages.get(name!) ?? [])].some((folder) =>
      entriesOf(folder, `.${subpath ?? ""}`).some((entry) => {
        const location = path.resolve(folder, entry);
        return (
          answers.stems.has(location) || answers.stems.has(stemOf(location))
        );
      }),
    );
    answers.entries.set(specifier, answer);
  }
  return answer;
}

/**
 * Every path an entry of a package can lie at, whatever conditions select it.
 * One that needs more than the manifest's own words, such as a pattern, is left
 * to the compiler.
 *
 * @param entry `.` for the package itself, or a subpath as `./name`.
 */
function entriesOf(folder: string, entry: string): string[] {
  let manifest: unknown;
  try {
    manifest = readJsonFile(path.join(folder, "package.json"));
  } catch {
    // Without a readable manifest the index is the entry.
  }
  if (typeof manifest !== "object" || manifest === null) return [entry];
  const { exports, main, types, typings } = manifest as Record<string, unknown>;
  if (exports === undefined || exports === null)
    return entry === "."
      ? [entry, ...stringsIn([main, types, typings])]
      : [entry];
  const own = (exports as Record<string, unknown>)[entry];
  // Exports without a subpath are those of the package itself.
  return stringsIn(own === undefined && entry === "." ? exports : own);
}

/** The texts at any depth of a JSON value. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(stringsIn)
    : [];
}

function isInstalled(file: string): boolean {
  return file.split(path.sep).includes("node_modules");
}

function stemOf(location: string): string {
  return location.replace(/(?:\.d)?\.(?:[cm]?[jt]sx?|json)$/i, "");
}
