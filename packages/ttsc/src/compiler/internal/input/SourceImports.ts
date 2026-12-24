import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { detachText } from "../../../internal/detachText";
import { readJsonFile } from "../project/readJsonFile";

/**
 * Read which modules a source names, and whether the members of a Program
 * plainly answer them.
 *
 * A watch asks this only to decide whether the compiler has to be asked. An
 * import counts as unanswered unless a member stands at its own path or at the
 * entry its package's manifest names, and text that merely looks like an import
 * costs one question to the compiler.
 *
 * @evidence contracts/common.md#principled-implementation An import counts as answered only by a member at its own path or at the entry its package's manifest names; everything else is left to the compiler's resolution.
 * @evidence contracts/common.md#clear-and-simple-design Reading a text, indexing the members and comparing the two are one function each, for every watch question about imports.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the answers decide and what a false match costs.
 * @evidence contracts/portability.md#os-neutral-implementation Relative specifiers are resolved by the native path functions; another spelling of a member only asks once more.
 * @evidence contracts/performance.md#efficient-algorithms One pass over a text, one over the members, and a fixed number of lookups per import.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller keeps an index for as long as its members, and it reads each manifest once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is kept here.
 */
export namespace SourceImports {
  /**
   * The modules a source names, relative ones as absolute paths.
   *
   * @evidence contracts/common.md#principled-implementation The source is read as it is now, and each form of import is told by its own words.
   * @evidence contracts/common.md#clear-and-simple-design One reading serves callers that need all imports and those that need only the silent ones.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing and is told as missing.
   * @evidence contracts/common.md#meaningful-documentation The returned fields state what each kind means.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions resolve a relative specifier from the source's directory.
   * @evidence contracts/performance.md#efficient-algorithms One reading and one pass per pattern.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller knows whether the source moved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The text is dropped on return: every name is a copy, which refers neither to the text nor to the folders a path was joined of.
   */
  export function read(file: string): Imports {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      // It left meanwhile; the event that says so moves the membership.
      return {
        bindings: [],
        effects: [],
        missing: true,
        references: [],
        suppressed: false,
      };
    }
    const directory = path.dirname(file);
    const located = (specifier: string): string =>
      detachText(
        /^\.{1,2}(?:\/|$)/.test(specifier)
          ? path.resolve(directory, specifier)
          : specifier,
      );
    const bindings = new Set<string>();
    const effects = new Set<string>();
    for (const [, keyword, call, , specifier] of text.matchAll(IMPORT))
      (keyword === "import" && call === undefined ? effects : bindings).add(
        located(specifier!),
      );
    const references = new Set<string>();
    for (const [, kind, , name] of text.matchAll(REFERENCE))
      references.add(
        detachText(kind === "path" ? path.resolve(directory, name!) : name!),
      );
    for (const [, name] of text.matchAll(JSX_SOURCE))
      references.add(detachText(`${name!}/jsx-runtime`));
    return {
      bindings: [...bindings],
      effects: [...effects],
      missing: false,
      references: [...references],
      suppressed: SUPPRESSION.test(text),
    };
  }

  /**
   * Index the members of one membership for `answered`.
   *
   * @evidence contracts/common.md#principled-implementation Members answer by their own path, and by the package folder they lie in.
   * @evidence contracts/common.md#clear-and-simple-design One pass builds every table.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only members count, never what else lies on disk.
   * @evidence contracts/common.md#meaningful-documentation The summary names the function that takes the index.
   * @evidence contracts/portability.md#os-neutral-implementation The compiler's slashes become native ones before a path is split.
   * @evidence contracts/performance.md#efficient-algorithms One visit per member, whose path is divided only below a `node_modules` folder.
   * @evidence contracts/performance.md#reuse-equivalent-work The index holds for as long as the members stay.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the index, which holds the members' own texts instead of others made of them.
   */
  export function index(files: Iterable<string>): Answers {
    const packages = new Map<string, Set<string>>();
    const members = new Set<string>();
    for (const member of files) {
      const normalized = path.normalize(member);
      const file = normalized === member ? member : normalized;
      members.add(file);
      if (!file.includes(`${path.sep}node_modules${path.sep}`)) continue;
      const parts = file.split(path.sep);
      const at = parts.lastIndexOf("node_modules");
      const name = parts[at + 1];
      if (name === undefined) continue;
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
    return { entries: new Map(), members, packages };
  }

  /**
   * Whether a member stands where an import looks, or the runtime itself
   * supplies it.
   *
   * @param specifier A module's name, or the absolute path `read` gave.
   * @evidence contracts/common.md#principled-implementation A member of another entry of the package says nothing about this one (samchon/ttsc#2517).
   * @evidence contracts/common.md#clear-and-simple-design One predicate decides for paths, packages and builtin modules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What the manifest does not plainly name stays unanswered.
   * @evidence contracts/common.md#meaningful-documentation The parameter states both forms.
   * @evidence contracts/portability.md#os-neutral-implementation Entries are resolved against native folders.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per ending a member can have, the usual ones first, and one manifest per folder of a package.
   * @evidence contracts/performance.md#reuse-equivalent-work An entry is answered once per index.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Answers live in the caller's index.
   */
  export function answered(answers: Answers, specifier: string): boolean {
    if (path.isAbsolute(specifier))
      return stands(answers, stemOf(path.normalize(specifier)));
    return isBuiltin(specifier) || entryStands(answers, specifier);
  }
}

/** The modules one source names. */
type Imports = {
  /** Those that bind what they import. */
  bindings: readonly string[];
  /** Those imported for their effects alone, silent in every source. */
  effects: readonly string[];
  /** Whether the source could not be read. */
  missing: boolean;
  /** Those a reference directive or a JSX comment names. */
  references: readonly string[];
  /** Whether a comment may hide the report of an import. */
  suppressed: boolean;
};

/** What the members of one membership answer. */
type Answers = {
  /** Whether the entry each package import names is a member, once asked. */
  entries: Map<string, boolean>;
  /** The members' native paths. */
  members: ReadonlySet<string>;
  /** The folders of each package with a member, by the name it is imported by. */
  packages: ReadonlyMap<string, ReadonlySet<string>>;
};

// A comment ends at its first `*/` and white space is read by one quantifier at
// a time. A pattern that can divide a run of comments or blanks in several ways
// tries each of them where no name follows, and their number doubles with every
// comment.
const IMPORT =
  /\b(import|from|require)\s*(?:(\()\s*)?(?:\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/\s*)*(["'`])([^"'`\r\n]+)\3/g;

const REFERENCE =
  /^[^\S\r\n]*\/\/\/\s*<reference\s[^>\r\n]*?\b(path|types)\s*=\s*(["'])([^"'\r\n]+)\2/gm;

const JSX_SOURCE = /@jsxImportSource\s+([^\s*]+)/g;

const SUPPRESSION = /@ts-(?:expect-error|ignore|nocheck)\b/;

function entryStands(answers: Answers, specifier: string): boolean {
  let answer = answers.entries.get(specifier);
  if (answer === undefined) {
    const [, name, subpath] = /^((?:@[^/]*\/)?[^/]*)(\/.*)?$/.exec(specifier)!;
    answer = [...(answers.packages.get(name!) ?? [])].some((folder) =>
      entriesOf(folder, `.${subpath ?? ""}`).some((entry) => {
        const location = path.resolve(folder, entry);
        return stands(answers, location) || stands(answers, stemOf(location));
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

/** Whether a member has this path without its ending, or is this folder's index. */
function stands(answers: Answers, stem: string): boolean {
  const index = `${stem}${stem.endsWith(path.sep) ? "" : path.sep}index`;
  return ENDINGS.some(
    (ending) =>
      answers.members.has(stem + ending) || answers.members.has(index + ending),
  );
}

/** What `stemOf` takes from a member's path, the usual endings first. */
const ENDINGS = [
  ".ts",
  ".d.ts",
  ".tsx",
  ".d.mts",
  ".d.cts",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".json",
];

function stemOf(location: string): string {
  return location.replace(/(?:\.d)?\.(?:[cm]?[jt]sx?|json)$/i, "");
}
