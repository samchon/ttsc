import { createHash } from "node:crypto";
import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { ParsedTexts } from "../../../internal/ParsedTexts";
import { detachText } from "../../../internal/detachText";
import { skipComments } from "../../../launcher/internal/skipComments";
import { readJsonFile } from "../project/readJsonFile";
import { compilerInputTextBytes } from "./compilerInputTextHash";

/**
 * Read which modules a source names, and whether the members of a Program
 * plainly answer them.
 *
 * A watch asks this only to decide whether the compiler has to be asked. An
 * import counts as unanswered unless a member stands at its own path or at the
 * entry of a package on the importing file's ancestor chain. Text that merely
 * looks like an import costs one question to the compiler.
 *
 * @evidence contracts/common.md#principled-implementation An import counts as answered only by a member at its own path or at the entry its package's manifest names; everything else is left to the compiler's resolution.
 * @evidence contracts/common.md#clear-and-simple-design Reading a text, indexing the members and comparing the two are one function each, for every watch question about imports.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the answers decide and what a false match costs.
 * @evidence contracts/portability.md#os-neutral-implementation Relative specifiers are resolved by the native path functions; another spelling of a member only asks once more.
 * @evidence contracts/performance.md#efficient-algorithms One pass over a text, one over the members, and at most one map lookup per ancestor for a known package.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller keeps the member index across edits. Package entries in one scan share successful manifest readings.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is kept here.
 */
export namespace SourceImports {
  /**
   * The modules a source may name, relative ones as absolute paths. Compare
   * `context` as well as names before reusing a previous compiler answer.
   *
   * @evidence contracts/common.md#principled-implementation A name can occur in prose. The prefix through the last candidate distinguishes an edit that turns prose into code. Bare side-effect declarations need only their names. Acorn reads escaped literal values without evaluating them.
   * @evidence contracts/common.md#clear-and-simple-design One reading serves callers that need all imports and those that need only the silent ones.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing and is told as missing.
   * @evidence contracts/common.md#meaningful-documentation The returned fields state what each kind means.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions resolve a relative specifier from the source's directory.
   * @evidence contracts/performance.md#efficient-algorithms The word search advances independently of the comment scan. Overlapping comments share their terminator and resume together. A quote search stops by the next unescaped delimiter of its kind. One prefix digest covers all speculative matches.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller knows whether the source moved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The text is dropped on return: every name is a copy, which refers neither to the text nor to the folders a path was joined of.
   */
  export function read(file: string): Imports {
    let text: string;
    try {
      text = compilerInputTextBytes(fs.readFileSync(file)).toString("utf8");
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
    // A word might be prose. Neither its apparent comments nor a quoted
    // name may advance the search past another word (#3318).
    // Even a leading // can be inside a block, a continued string or a
    // template. Stop skipping at a possible closer or substitution.
    const word =
      /^[^\S\r\n\u2028\u2029]*\/\/[^*"'$`\r\n\u2028\u2029]*|\b(import|from|require)\b\s*/gm;
    // A candidate's delimiter is the only quote which ends its name (#3361).
    // A word followed by a quote cannot start at an escaped delimiter.
    const string = /(["'])((?:(?!\1)[^\\\r\n]|\\(?:\r\n|[\s\S]))+)\1/y;
    const template = /(`)((?:[^`\\]|\\[\s\S])+)`/y;
    const bare = /[\s;]*import\s*/y;
    let direct = true;
    let through = 0;
    const scan = { until: Infinity, line: -1, block: -1 };
    // A comment that spans another word waits for its end. All line
    // comments in flight end at the same newline. Blocks share the next
    // terminator unless its star belongs to the opening delimiter (#2619).
    const waiting = new Map<number, number>();
    const advance = (): RegExpExecArray | null => {
      for (let match; (match = word.exec(text)) !== null; )
        if (match[1]) return match;
      return null;
    };
    let next = advance();
    const first = (): number => {
      let at = next?.index ?? Infinity;
      if (waiting.size)
        for (const end of waiting.keys()) at = Math.min(at, end);
      return at;
    };
    while (next || waiting.size) {
      let at = first();
      let kinds: number;
      if (next && next.index === at) {
        // A word cannot itself be a name or an opening parenthesis.
        kinds = next[1] === "import" ? EFFECT : BINDING;
        if (waiting.size) waiting.delete(at);
        at = word.lastIndex;
        next = advance();
        scan.until = first();
        if (text[at] === "/") at = skipComments(text, at, scan);
      } else {
        kinds = waiting.get(at)!;
        waiting.delete(at);
        scan.until = first();
        at = skipComments(text, at, scan);
      }
      if (at < scan.until && text[at] === "(" && kinds !== CALL) {
        kinds = CALL;
        at = skipComments(text, at + 1, scan);
      }
      if (at >= scan.until) {
        waiting.set(at, (waiting.get(at) ?? 0) | kinds);
        continue;
      }
      const quoted = text[at] === "`" ? template : string;
      quoted.lastIndex = at;
      const name = quoted.exec(text);
      if (name) {
        // Consecutive bare imports at the start cannot be inside prose.
        // Other candidates need the text leading up to them (#3360).
        if (direct) {
          bare.lastIndex = through;
          direct =
            quoted === string && bare.test(text) && bare.lastIndex === at;
        }
        through = Math.max(through, quoted.lastIndex);
        const module = located(literalName(name[0], name[2]!));
        if ((kinds & EFFECT) !== 0) effects.add(module);
        if ((kinds & (BINDING | CALL)) !== 0) bindings.add(module);
      }
    }
    const references = new Set<string>();
    for (const line of text.matchAll(DIRECTIVE)) {
      const match = REFERENCE.exec(line[0]);
      if (!match) continue;
      const [, kind, , name] = match;
      references.add(
        detachText(kind === "path" ? path.resolve(directory, name!) : name!),
      );
      through = Math.max(through, line.index + match[0].length);
    }
    // TypeScript-Go records pragma names in lowercase. Keep both spellings
    // because a mode change need not edit this file. Apparent pragmas in
    // prose can add a question but cannot rule out the project runtime.
    let jsx: Imports["jsx"];
    for (const match of text.matchAll(JSX_SOURCE)) {
      const base = match[1] ?? "react";
      jsx ??= { standard: new Set(), dev: new Set() };
      const name = located(`${base}/jsx-runtime`);
      references.add(name);
      jsx.standard.add(name);
      jsx.dev.add(located(`${base}/jsx-dev-runtime`));
      through = Math.max(through, match.index + match[0].length);
    }
    return {
      bindings: [...bindings],
      context:
        direct && references.size === 0
          ? undefined
          : createHash("sha256").update(text.slice(0, through)).digest("hex"),
      effects: [...effects],
      jsx,
      missing: false,
      references: [...references],
      suppressed: SUPPRESSION.test(text),
    };
  }

  /**
   * Whether every import of a source is one that a check reports: none is for
   * its effects alone, and no comment can hide a report.
   *
   * Nearly every source is so. A watch asks this about all of them after its
   * first build, when the compiler still holds what it needed, and reading them
   * as texts let the launcher grow by several MiB just then
   * (samchon/ttsc#2895). The bytes answer it in one buffer.
   *
   * @param buffer Where the bytes are read to. A source that fills it is not
   *   searched and counts as not plain.
   * @returns False also where only the text of the source could tell.
   * @evidence contracts/common.md#principled-implementation An import for effects has a name or a comment behind its word, and every suppression begins with the same bytes; whatever else may match is left to `read`.
   * @evidence contracts/common.md#clear-and-simple-design One question beside `read`, which alone names the imports.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No extension and no size decides: a source that does not fit is read in full.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the answer spares, and the return value which side a doubt falls on.
   * @evidence contracts/portability.md#os-neutral-implementation Node opens the native path. UTF-16 marks defer to the compiler decoder. ASCII words are contiguous in UTF-8.
   * @evidence contracts/performance.md#efficient-algorithms Native searches pass over the bytes once each, and only what follows an import's word is looked at.
   * @evidence contracts/performance.md#reuse-equivalent-work One buffer serves every source of a caller.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes in finally, and no text is made.
   */
  export function plain(file: string, buffer: Buffer): boolean {
    let length = 0;
    try {
      const descriptor = fs.openSync(file, "r");
      try {
        for (let count = -1; count !== 0; length += count)
          count = fs.readSync(
            descriptor,
            buffer,
            length,
            buffer.length - length,
            null,
          );
      } finally {
        fs.closeSync(descriptor);
      }
    } catch {
      // `read` tells what an unreadable source names.
      return false;
    }
    if (length === buffer.length) return false;
    // Neither byte can start UTF-8. Both UTF-16 marks split ASCII words
    // across two-byte units, so leave those files to the text scan (#3407).
    if (length !== 0 && buffer[0]! >= 0xfe) return false;
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(SUPPRESSION_START)) return false;
    for (
      let at = bytes.indexOf(IMPORT_WORD);
      at !== -1;
      at = bytes.indexOf(IMPORT_WORD, at + IMPORT_WORD.length)
    ) {
      let next = at + IMPORT_WORD.length;
      while (next < length && isBlank(bytes[next]!)) ++next;
      if (next < length && mayBeginName(bytes[next]!)) return false;
    }
    return true;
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
    const packages = new Map<string, Map<string, Set<string>>>();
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
      let scopes = packages.get(imported);
      if (!scopes) packages.set(imported, (scopes = new Map()));
      const parent = path.dirname(parts.slice(0, at + 1).join(path.sep));
      let folders = scopes.get(parent);
      if (!folders) scopes.set(parent, (folders = new Set()));
      folders.add(parts.slice(0, at + (scoped ? 3 : 2)).join(path.sep));
    }
    return { members, packages };
  }

  /**
   * Whether a member stands where an import looks, or the runtime itself
   * supplies it.
   *
   * @param specifier A module's name, or the absolute path `read` gave.
   * @param file The importing file, which determines package visibility.
   * @evidence contracts/common.md#principled-implementation The requested extension limits possible members. Every alternative export target must be accounted for because neither scan knows the active conditions (#3409).
   * @evidence contracts/common.md#clear-and-simple-design One predicate decides for paths, packages and builtin modules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What the manifest does not plainly name stays unanswered.
   * @evidence contracts/common.md#meaningful-documentation The parameter states both forms.
   * @evidence contracts/portability.md#os-neutral-implementation Entries are resolved against native folders.
   * @evidence contracts/performance.md#efficient-algorithms Each target needs a bounded set of member lookups. The first unanswered export ends the check.
   * @evidence contracts/performance.md#reuse-equivalent-work An entry is answered once per installation scope and scan. Subpaths share the same parsed manifest.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller drops the readings or the entire index after each scan.
   */
  export function answered(
    answers: Answers,
    specifier: string,
    file: string,
  ): boolean {
    if (path.isAbsolute(specifier))
      return stands(answers, path.normalize(specifier));
    return isBuiltin(specifier) || entryStands(answers, specifier, file);
  }
}

/** The modules one source names. */
type Imports = {
  /** Those that bind what they import. */
  bindings: readonly string[];
  /** Prefix digest for candidates that could have been prose (#3360). */
  context?: string;
  /** Those imported for their effects alone, silent in every source. */
  effects: readonly string[];
  /** Runtime candidates from pragmas, grouped by the compiler's JSX mode. */
  jsx?: { standard: Set<string>; dev: Set<string> };
  /** Whether the source could not be read. */
  missing: boolean;
  /** Reference directives and the standard runtime of each JSX pragma. */
  references: readonly string[];
  /** Whether a comment may hide the report of an import. */
  suppressed: boolean;
};

/** What the members of one membership answer. */
type Answers = {
  /** Only these answers depend on manifests and the imports of one scan. */
  readings?: {
    entries: Map<ReadonlySet<string>, Map<string, boolean>>;
    texts: ParsedTexts;
  };
  /** The members' native paths. */
  members: ReadonlySet<string>;
  /** Package folders by import name and the parent of node_modules. */
  packages: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>;
};

// A shared comment can follow several words. A call has already consumed
// its parenthesis, so only the other two forms may still take one (#3074).
const EFFECT = 1;
const BINDING = 2;
const CALL = 4;

// Keep the whitespace searches on one line even at U+2028 and U+2029.
const DIRECTIVE = /^[^\S\r\n\u2028\u2029]*\/\/\/.*$/gm;

const REFERENCE =
  /^\s*\/\/\/\s*<reference\s[^>]*?\b(path|types)\s*=\s*(["'])([^"']+)\2/;

const JSX_SOURCE = /@jsx(?:ImportSource\s+([^\s*]+)|Runtime\s+automatic\b)/gi;

const SUPPRESSION = /@ts-(?:expect-error|ignore|nocheck)\b/;

const SUPPRESSION_START = Buffer.from("@ts-");

const IMPORT_WORD = Buffer.from("import");

/** Decode escapes and normalize template line endings. Prose may be invalid. */
function literalName(literal: string, raw: string): string {
  if (!raw.includes("\\"))
    return literal[0] === "`" ? raw.replace(/\r\n?/g, "\n") : raw;
  const { parseExpressionAt }: typeof import("acorn") = require("acorn");
  try {
    const node = parseExpressionAt(literal, 0, { ecmaVersion: "latest" });
    if (node.type === "Literal" && typeof node.value === "string")
      return node.value;
    if (node.type === "TemplateLiteral" && node.expressions.length === 0)
      return node.quasis[0]!.value.cooked ?? raw;
  } catch {
    // Keep the original spelling for a conservative compiler question.
  }
  return raw;
}

/** Single-byte white space matched by the import word search. */
function isBlank(byte: number): boolean {
  return byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);
}

/**
 * Whether the name of an import for effects, or a comment before it, can begin
 * with a byte: a quote, a slash, or part of a longer character, which can be
 * white space.
 */
function mayBeginName(byte: number): boolean {
  return (
    byte === 0x22 ||
    byte === 0x27 ||
    byte === 0x60 ||
    byte === 0x2f ||
    byte >= 0x80
  );
}

/** A sibling installation cannot answer this file's import (#3073). */
function entryStands(
  answers: Answers,
  specifier: string,
  file: string,
): boolean {
  const [, name, subpath] = /^((?:@[^/]*\/)?[^/]*)(\/.*)?$/s.exec(specifier)!;
  const scopes = answers.packages.get(name!);
  if (!scopes) return false;
  // A nearer installation with another entry leaves the question open.
  let directory = path.dirname(path.normalize(file));
  let folders = scopes.get(directory);
  while (!folders) {
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
    folders = scopes.get(directory);
  }
  const { entries, texts } = (answers.readings ??= {
    entries: new Map<ReadonlySet<string>, Map<string, boolean>>(),
    texts: new ParsedTexts(),
  });
  let known = entries.get(folders);
  if (!known) entries.set(folders, (known = new Map()));
  let answer = known.get(specifier);
  if (answer === undefined) {
    answer = [...folders].some((folder) =>
      entryAnswered(answers, folder, `.${subpath ?? ""}`, texts),
    );
    known.set(specifier, answer);
  }
  return answer;
}

/**
 * Leave ambiguous targets to the compiler. In particular, the other branch of
 * an import/require pair cannot answer for the selected one (#3409).
 *
 * @param entry `.` for the package itself, or a subpath as `./name`.
 */
function entryAnswered(
  answers: Answers,
  folder: string,
  entry: string,
  texts: ParsedTexts,
): boolean {
  let manifest: unknown;
  try {
    manifest = readJsonFile(path.join(folder, "package.json"), texts);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  if (manifest === undefined) manifest = {};
  if (typeof manifest !== "object" || manifest === null) return false;
  const { exports, main, types, typings, typesVersions } = manifest as Record<
    string,
    unknown
  >;
  if (exports === undefined || exports === null) {
    if (typesVersions !== undefined) return false;
    // TypeScript-Go's getPackageFile prefers declarations to main.
    // An unrelated index cannot vouch for a declared target.
    const target =
      entry === "." ? (typings ?? types ?? main ?? "index") : entry;
    return (
      typeof target === "string" &&
      stands(answers, path.resolve(folder, target))
    );
  }
  // As in the compiler's loadModuleFromExports, only conditions, arrays and
  // strings can supply a root without an explicit dot entry (#3070).
  const own = (exports as Record<string, unknown>)[entry];
  if (
    entry === "." &&
    own === undefined &&
    typeof exports === "object" &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key[0] === "." || key[0] === "#")
  )
    return false;
  const pending = [entry === "." && own === undefined ? exports : own];
  while (pending.length) {
    const target = pending.pop();
    if (typeof target === "string") {
      if (
        !target.startsWith("./") ||
        target.includes("*") ||
        !stands(answers, path.resolve(folder, target))
      )
        return false;
    } else {
      if (typeof target !== "object" || target === null) return false;
      const alternatives = Object.values(target);
      if (!alternatives.length) return false;
      for (const alternative of alternatives) pending.push(alternative);
    }
  }
  return true;
}

/**
 * TypeScript-Go's module/resolver.go tryAddingExtensions separates module
 * families. Only an implicit ending can also name a directory index here. A
 * more involved substitution stays a compiler question (#3409).
 */
function stands({ members }: Answers, location: string): boolean {
  if (members.has(location)) return true;
  const extension = path.extname(location);
  if (extension === ".mjs" || extension === ".cjs") {
    const stem = location.slice(0, -4);
    const suffix = extension === ".mjs" ? "mts" : "cts";
    return (
      members.has(`${stem}.${suffix}`) || members.has(`${stem}.d.${suffix}`)
    );
  }
  if (extension === ".js" || extension === ".jsx") {
    const stem = location.slice(0, -extension.length);
    return SCRIPT_ENDINGS.some((ending) => members.has(stem + ending));
  }
  if (/^\.(?:[cm]?ts|tsx|json)$/.test(extension)) return false;
  const index = path.join(location, "index");
  return SCRIPT_ENDINGS.some(
    (ending) => members.has(location + ending) || members.has(index + ending),
  );
}

const SCRIPT_ENDINGS = [".ts", ".d.ts", ".tsx", ".js", ".jsx"];
