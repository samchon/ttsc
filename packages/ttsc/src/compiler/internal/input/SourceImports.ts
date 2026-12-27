import { createHash } from "node:crypto";
import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { ParsedTexts } from "../../../internal/ParsedTexts";
import { detachText } from "../../../internal/detachText";
import { skipComments } from "../../../launcher/internal/skipComments";
import { isDeclarationFile } from "../isDeclarationFile";
import type { CompilerProjectSelection } from "../project/CompilerProjectSelection";
import { readJsonFile } from "../project/readJsonFile";
import { compilerInputTextBytes } from "./compilerInputTextHash";
import { literalName } from "./literalName";

/**
 * Read which modules a source names, and whether the members of a Program
 * plainly answer them.
 *
 * A watch asks this only to decide whether the compiler has to be asked. An
 * import counts as unanswered unless a member stands at its own path or at the
 * entry of a package on the importing file's ancestor chain. An earlier
 * candidate outside the Program leaves the import unanswered (#3483). So does a
 * compiler option that can redirect the lookup (#3537).
 *
 * @evidence contracts/common.md#principled-implementation Only an unredirected builtin, member or package entry can answer. A speculative match costs a compiler question.
 * @evidence contracts/common.md#clear-and-simple-design Reading a text, indexing the members and comparing the two are one function each, for every watch question about imports.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package is resolved here and no place is guessed.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the answers decide and what a false match costs.
 * @evidence contracts/portability.md#os-neutral-implementation Relative specifiers are resolved by the native path functions; another spelling of a member only asks once more.
 * @evidence contracts/performance.md#efficient-algorithms One pass over a text and one over new members. The first package lookup groups the normalized paths by installation.
 * @evidence contracts/performance.md#reuse-equivalent-work A frozen Program list shares its path index across edits. Each scan owns its manifest readings and candidate presence checks.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One weak entry per indexed frozen list retains its members and any package groups. Callers own the observations on disk.
 */
export namespace SourceImports {
  /**
   * The modules a source may name, relative ones as absolute paths. A final
   * separator keeps a directory distinct from a file. Compare `context` as well
   * as names before reusing a previous compiler answer. The selection supplies
   * the implicit imports from compiler/fileloader.go (#3541).
   *
   * @param detach Copy a name out of the text it was read from.
   * @evidence contracts/common.md#principled-implementation The prefix includes attributes that can override the import mode and possible external module indicators when they control tslib. Acorn decodes escapes.
   * @evidence contracts/common.md#clear-and-simple-design One reading serves callers that need all imports and those that need only the silent ones.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A source that cannot be read names nothing and is told as missing.
   * @evidence contracts/common.md#meaningful-documentation The returned fields state what each kind means.
   * @evidence contracts/portability.md#os-neutral-implementation Compiler separators become native ones. The resolved path retains the directory intent of a final separator or dot component.
   * @evidence contracts/performance.md#efficient-algorithms The word search advances independently of the comment scan. Overlapping comments share their terminator and resume together. A quote search stops by the next unescaped delimiter of its kind. One prefix digest covers all speculative matches.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller knows whether the source moved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The text is dropped on return: every name is a copy, which refers neither to the text nor to the folders a path was joined of.
   */
  export function read(
    file: string,
    helpers?: Rules["helpers"],
    detach: (part: string) => string = detachText,
  ): Imports {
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
      detach(
        /^\.{1,2}(?:[/\\]|$)/.test(specifier)
          ? relativeLocation(directory, specifier)
          : specifier,
      );
    const bindings = new Set<string>();
    const effects = new Set<string>();
    // A word might be prose. Neither its apparent comments nor a quoted
    // name may advance the search past another word (#3318).
    // Even a leading // can be inside a block, a continued string or a
    // template. Stop skipping at a possible closer or substitution.
    const word =
      /^[^\S\r\n\u2028\u2029]*\/\/[^*"'$`\r\n\u2028\u2029]*|\b(import|from|require|with|assert)\b\s*/gm;
    // A candidate's delimiter is the only quote which ends its name (#3361).
    // A word followed by a quote cannot start at an escaped delimiter.
    const string = /(["'])((?:(?!\1)[^\\\r\n]|\\(?:\r\n|[\s\S]))+)\1/y;
    const template = /(`)((?:[^`\\]|\\[\s\S])+)`/y;
    const bare = /[\s;]*import\s*/y;
    let direct = true;
    let requires = true;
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
        const token = next[1];
        kinds =
          token === "with" || token === "assert"
            ? ATTRIBUTE
            : token === "import"
              ? EFFECT
              : token === "require"
                ? REQUIRE
                : BINDING;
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
      // Type imports put a colon between the keyword and the attributes.
      if (at < scan.until && text[at] === ":" && kinds & ATTRIBUTE) {
        kinds = ATTRIBUTE;
        at = skipComments(text, at + 1, scan);
      }
      if (
        at < scan.until &&
        text[at] === "(" &&
        kinds & (BINDING | EFFECT | REQUIRE)
      ) {
        kinds = kinds === REQUIRE ? REQUIRE : CALL;
        at = skipComments(text, at + 1, scan);
      }
      if (at >= scan.until) {
        waiting.set(at, (waiting.get(at) ?? 0) | kinds);
        continue;
      }
      // An apparent name in a comment inside the attributes must not
      // truncate a later mode. Search keywords independently of names.
      if (kinds & ATTRIBUTE && text[at] === "{" && !direct) {
        if (at >= through) through = attributesEnd(text, at);
        continue;
      }
      if (kinds === ATTRIBUTE) continue;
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
        const specifier = literalName(name[0], name[2]!);
        // Only the absolute spelling can match paths when the two spellings
        // have the same location (#3537).
        if (direct && path.isAbsolute(specifier)) direct = false;
        const module = located(specifier);
        if ((kinds & EFFECT) !== 0) effects.add(module);
        if ((kinds & (BINDING | CALL | REQUIRE)) !== 0) bindings.add(module);
        requires &&= kinds === REQUIRE;
      }
    }
    let directives: Directive[] | undefined;
    const references = new Set<string>();
    for (const line of text.matchAll(DIRECTIVE)) {
      const directive = reference(line[0], directory, detach);
      if (!directive) continue;
      (directives ??= []).push(directive);
      references.add(directive.name);
      through = Math.max(through, line.index + line[0].length);
    }
    // TypeScript-Go records pragma names in lowercase. Keep both spellings
    // because a mode change need not edit this file. Apparent pragmas in
    // prose can add a question but cannot rule out the project runtime.
    let jsx: Imports["jsx"];
    for (const base of pragmas(text, (end) => {
      direct = false;
      through = Math.max(through, end);
    })) {
      jsx ??= { standard: new Set(), dev: new Set() };
      const name = located(`${base}/jsx-runtime`);
      references.add(name);
      jsx.standard.add(name);
      jsx.dev.add(located(`${base}/jsx-dev-runtime`));
    }
    let byFormat = false;
    if (helpers && !isDeclarationFile(file)) {
      // JS and isolated or forced modules always import helpers. Otherwise
      // an edit can activate an apparent import, export or JSX tag in prose.
      if (
        /\.[cm]?jsx?$/i.test(file) ||
        helpers === "all" ||
        /^\s*export\b/.test(text) ||
        (helpers !== "legacy" && /\.[cm]ts$/i.test(file))
      )
        effects.add("tslib");
      else {
        const indicators =
          helpers === "jsx" && /\.tsx$/i.test(file)
            ? /\b(?:import|export)\b|</g
            : /\b(?:import|export)\b/g;
        for (const match of text.matchAll(indicators)) {
          effects.add("tslib");
          direct = false;
          through = Math.max(through, match.index + match[0].length);
        }
        byFormat = helpers !== "legacy" && !effects.has("tslib");
      }
    }
    return {
      bindings: [...bindings],
      byFormat,
      context:
        direct && references.size === 0
          ? undefined
          : createHash("sha256").update(text.slice(0, through)).digest("hex"),
      directives,
      effects: [...effects],
      jsx,
      missing: false,
      mode:
        requires && bindings.size && !effects.size && !byFormat && !jsx
          ? "require"
          : direct
            ? "static"
            : undefined,
      references: [...references],
      suppressed: SUPPRESSION.test(text),
    };
  }

  /**
   * Possible runtime bases in an already decoded source. The optional visitor
   * records the prefix to compare even for a pragma that disables a runtime.
   *
   * @evidence contracts/common.md#principled-implementation The parser lowercases pragma names. An automatic runtime without a base can select React.
   * @evidence contracts/common.md#clear-and-simple-design Installed files and project sources share the pragma grammar.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A possible classic pragma cannot rule out a separate source or the configured runtime.
   * @evidence contracts/common.md#meaningful-documentation The summary describes the base and prefix callback.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The names are source text.
   * @evidence contracts/performance.md#efficient-algorithms One search yields bases in source order.
   * @evidence contracts/performance.md#reuse-equivalent-work Both callers supply the text they already read.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The iterator borrows the text only during the scan. Callers copy retained names.
   */
  export function* pragmas(
    text: string,
    through?: (end: number) => void,
  ): Iterable<string> {
    for (const match of text.matchAll(JSX_SOURCE)) {
      through?.(match.index + match[0].length);
      if (match[2] !== "classic") yield match[1] ?? "react";
    }
  }

  /**
   * Whether the package makes an apparent script import tslib in auto mode.
   * Only ask for a source whose reading sets `byFormat`.
   *
   * @evidence contracts/common.md#principled-implementation TypeScript-Go's GetExternalModuleIndicatorOptions forces modules in an ES module scope. The caller accounts for syntax and extension first.
   * @evidence contracts/common.md#clear-and-simple-design The source reading stays independent of the manifest. Both watches can recheck the scope without rereading the text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed inspection leaves the possible import for the compiler.
   * @evidence contracts/common.md#meaningful-documentation The summary states which sources still need the check.
   * @evidence contracts/portability.md#os-neutral-implementation The nearest scope follows native parents from the importing directory.
   * @evidence contracts/performance.md#efficient-algorithms One visit per new ancestor until the nearest manifest or previously visited directory.
   * @evidence contracts/performance.md#reuse-equivalent-work Self references share the same scope within the scan.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Scope entries expire with the scan's disk readings.
   */
  export function moduleScope(answers: Answers, file: string): boolean {
    try {
      return scope(answers, path.dirname(file))?.type === "module";
    } catch {
      return true;
    }
  }

  /**
   * The project JSX runtime at the importing source, when eligible.
   *
   * @evidence contracts/common.md#principled-implementation TypeScript-Go's fileloader.go adds the runtime on JavaScript and TSX inputs.
   * @evidence contracts/common.md#clear-and-simple-design Both scans use the same project name and importer base. Pragmas are separate speculative candidates.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The extension test follows the source kinds the compiler accepts.
   * @evidence contracts/common.md#meaningful-documentation Absence covers an unset runtime or a source without a synthetic JSX import.
   * @evidence contracts/portability.md#os-neutral-implementation Relative names use the same native path conversion as explicit imports.
   * @evidence contracts/performance.md#efficient-algorithms Only a configured relative runtime needs a path calculation.
   * @evidence contracts/performance.md#reuse-equivalent-work The selection holds one name. Each source's scan keeps its located import with the others.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the name.
   */
  export function runtime(file: string, jsx?: string): string | undefined {
    if (!jsx || !/\.(?:[cm]?jsx?|tsx)$/i.test(file)) return undefined;
    return /^\.{1,2}[/\\]/.test(jsx)
      ? relativeLocation(path.dirname(file), jsx)
      : jsx;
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
   * @evidence contracts/common.md#principled-implementation An import for effects has a name or a comment behind its word. A suppression or JSX pragma starts with an ASCII prefix the parser folds to lowercase.
   * @evidence contracts/common.md#clear-and-simple-design One question beside `read`, which alone names the imports.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No extension and no size decides: a source that does not fit is read in full.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the answer spares, and the return value which side a doubt falls on.
   * @evidence contracts/portability.md#os-neutral-implementation Node opens the native path. UTF-16 marks defer to the compiler decoder. ASCII words are contiguous in UTF-8.
   * @evidence contracts/performance.md#efficient-algorithms Native searches pass over the bytes once each. Only bytes after an at sign or import word need inspection.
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
    for (
      let at = bytes.indexOf(0x40);
      at !== -1;
      at = bytes.indexOf(0x40, at + 1)
    ) {
      // The parser folds pragma names, including @TS-NOCHECK (#3558).
      const first = bytes[at + 1]! | 0x20;
      const second = bytes[at + 2]! | 0x20;
      if (
        (first === 0x74 && second === 0x73 && bytes[at + 3] === 0x2d) ||
        (first === 0x6a && second === 0x73 && (bytes[at + 3]! | 0x20) === 0x78)
      )
        return false;
    }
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

  const programs = new WeakMap<readonly string[], Answers>();

  /**
   * Start a scan over a reported Program. Only a frozen list of file names
   * identifies the same members across edits (#3530).
   *
   * @evidence contracts/common.md#principled-implementation The same frozen string array gives the same native paths and package folders. Every scan starts without observations of files on disk.
   * @evidence contracts/common.md#clear-and-simple-design The plan checks members and the joining scan also checks imports against the same index.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A readonly type alone cannot rule out edits through a mutable alias.
   * @evidence contracts/common.md#meaningful-documentation The summary identifies the condition for reuse.
   * @evidence contracts/portability.md#os-neutral-implementation The index uses native separators without assuming a case policy.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per scan. Only a miss inspects the list and checks whether it is frozen.
   * @evidence contracts/performance.md#reuse-equivalent-work Scans share the normalized set and lazy package lookup. Each gets its own readings.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A weak key releases its index with the last owner of the list. Mutable inputs leave no entry.
   */
  export function program(files: readonly string[]): Answers {
    let shared = programs.get(files);
    if (shared === undefined) {
      shared = index(files);
      if (!Object.isFrozen(files)) return shared;
      programs.set(files, shared);
    }
    return { ...shared };
  }

  /**
   * Index members for `answered`. Relative imports use the paths alone.
   *
   * @evidence contracts/common.md#principled-implementation Members answer by their own path, and by the package folder they lie in.
   * @evidence contracts/common.md#clear-and-simple-design The package lookup shares the native paths already computed for membership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only members count, never what else lies on disk.
   * @evidence contracts/common.md#meaningful-documentation The summary names the function that takes the index.
   * @evidence contracts/portability.md#os-neutral-implementation The compiler's slashes become native ones before a path is split.
   * @evidence contracts/performance.md#efficient-algorithms One visit per member. Only a package query needs another pass over distinct paths, splitting only those below node_modules.
   * @evidence contracts/performance.md#reuse-equivalent-work The index holds for as long as the members stay.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the index, which holds the members' own texts instead of others made of them.
   */
  export function index(files: Iterable<string>): Answers {
    const members = new Set<string>();
    for (const member of files) {
      const normalized = path.normalize(member);
      members.add(normalized === member ? member : normalized);
    }
    let packages: Packages | undefined;
    return { members, packages: () => (packages ??= groupPackages(members)) };
  }

  function groupPackages(members: ReadonlySet<string>): Packages {
    const packages = new Map<string, Map<string, Set<string>>>();
    for (const file of members) {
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
    return packages;
  }

  /**
   * Prepare lookup rules and implicit imports for both scans. Absence means
   * ordinary candidate checks without synthetic imports.
   *
   * @evidence contracts/common.md#principled-implementation TypeScript-Go tries paths before package lookup. Core compiler options select export maps and module detection. GetJSXImplicitImportBase also honors a configured source under preserve. Null resets the configured option.
   * @evidence contracts/common.md#clear-and-simple-design Both scans receive the same selection rules. The compiler chooses among ambiguous targets.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable response frame proves no shortcut. The selected assignments already include inspected response files.
   * @evidence contracts/common.md#meaningful-documentation The summary defines absence. The comments name the compiler decisions and conservative cases.
   * @evidence contracts/portability.md#os-neutral-implementation Path patterns compare literal module text. The caller supplies native absolute locations for relative imports.
   * @evidence contracts/performance.md#efficient-algorithms One pass prepares wildcard prefixes and suffixes. Each name needs an exact property check and at most one pass over those wildcards.
   * @evidence contracts/performance.md#reuse-equivalent-work The watch keeps one set of rules per selection across edits. Its identity separates answers across option changes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Replacement releases the prior selection's path table and wildcard parts with its last scan.
   */
  export function redirects(
    selection: ReturnType<typeof CompilerProjectSelection.read>,
  ): Rules | undefined {
    if (selection.inspectionError !== undefined) return { test: () => true };
    const { assignments, project } = selection;
    const option = (name: string): unknown =>
      assignments.has(name)
        ? assignments.get(name)
        : project.compilerOptions[name];
    const paths = option("paths") ?? {};
    const keys = Object.keys(paths);
    const suffixes = option("moduleSuffixes");
    const suffixed = Array.isArray(suffixes)
      ? suffixes.some((suffix) => suffix !== "")
      : suffixes != null && suffixes !== "";
    const roots = option("rootDirs");
    const layered = Array.isArray(roots) && roots.length !== 0;
    const allowJs = (option("allowJs") ?? option("checkJs")) === true;
    const typeRoots = option("typeRoots");
    const customRoots = Array.isArray(typeRoots) && typeRoots.length !== 0;
    const module = option("module");
    const strategy = option("moduleResolution");
    const resolution =
      typeof strategy === "string" ? strategy.toLowerCase() : "";
    const nodeModule = typeof module === "string" && /^node/i.test(module);
    const node =
      resolution === "nodenext" ||
      resolution === "node16" ||
      (nodeModule && resolution !== "bundler");
    const commonJs =
      nodeModule || (typeof module === "string" && /^commonjs$/i.test(module));
    const ignoreExports = option("resolvePackageJsonExports") === false;
    const source = option("jsxImportSource");
    const mode = option("jsx");
    const automatic =
      typeof mode === "string" && /^react-jsx(dev)?$/i.test(mode);
    const base =
      typeof source === "string" && source ? source : automatic ? "react" : "";
    const runtime =
      automatic && /dev$/i.test(mode) ? "jsx-dev-runtime" : "jsx-runtime";
    const jsx = base ? `${base}/${runtime}` : undefined;
    let helpers: Rules["helpers"];
    if (option("importHelpers") === true) {
      const detection = option("moduleDetection");
      if (
        option("isolatedModules") === true ||
        option("verbatimModuleSyntax") === true ||
        (typeof detection === "string" && /^force$/i.test(detection)) ||
        (!detection && nodeModule)
      )
        helpers = "all";
      else if (typeof detection === "string" && /^legacy$/i.test(detection))
        helpers = "legacy";
      else helpers = automatic ? "jsx" : "auto";
    }
    if (
      !suffixed &&
      !layered &&
      !allowJs &&
      !customRoots &&
      !node &&
      !commonJs &&
      !keys.length &&
      !ignoreExports &&
      !jsx &&
      !helpers
    )
      return undefined;
    // module/resolver.go MatchPatternOrExact and core.Pattern.Matches.
    // A relative import shares its location with an absolute spelling.
    // A pattern matching that location can cost an extra compiler question.
    const patterns: [string, string][] = [];
    for (const key of keys) {
      const at = key.indexOf("*");
      if (at !== -1) patterns.push([key.slice(0, at), key.slice(at + 1)]);
    }
    const test = (specifier: string): boolean => {
      if (Object.hasOwn(paths, specifier)) return true;
      for (const [prefix, suffix] of patterns)
        if (
          specifier.length >= prefix.length + suffix.length &&
          specifier.startsWith(prefix) &&
          specifier.endsWith(suffix)
        )
          return true;
      // resolveNodeLikeWorker skips URI names before probing files.
      return (
        (suffixed && !specifier.startsWith("node:")) ||
        (layered && path.isAbsolute(specifier))
      );
    };
    return {
      allowJs,
      commonJs,
      customRoots,
      helpers,
      ignoreExports,
      jsx,
      node,
      test,
    };
  }

  /**
   * Directives the members cannot answer. A skipped diagnostic can hide a
   * missing path even from the compiler's lookup report, so the watch also
   * collects its candidate files (#3558).
   *
   * @evidence contracts/common.md#principled-implementation getSourceFileFromReference accepts an explicit path unchanged and tries the first supported extension group otherwise. Types and library lookups have their own compiler rules.
   * @evidence contracts/common.md#clear-and-simple-design Both scans keep directives separate from modules even when their spellings coincide.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only membership at a path candidate can spare a question. No package or module substitution answers a directive.
   * @evidence contracts/common.md#meaningful-documentation The summary explains the additional file collection.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths were resolved against each importing source.
   * @evidence contracts/performance.md#efficient-algorithms Each directive needs at most five membership tests.
   * @evidence contracts/performance.md#reuse-equivalent-work The callers compare source context or fingerprints before checking directives again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only unresolved paths survive in the current watch question.
   */
  export function unresolved(
    directives: readonly Directive[],
    answers: Answers,
    redirected?: Rules,
    paths?: string[],
  ): string[] {
    const names: string[] = [];
    for (const { kind, name } of directives) {
      if (kind === "path") {
        const endings = redirected?.allowJs ? SCRIPT_ENDINGS : TYPED_ENDINGS;
        const candidates = path.extname(name)
          ? [name]
          : endings.map((ending) => name + ending);
        const member = candidates.findIndex((file) =>
          answers.members.has(file),
        );
        if (member !== -1) {
          candidates.length = member;
          if (!candidates.some((file) => present(answers, file))) continue;
        }
        paths?.push(...candidates);
      }
      names.push(name);
    }
    return names;
  }

  /**
   * Whether a member stands where an import looks, or the runtime itself
   * supplies it.
   *
   * @param specifier A module's name, or the absolute path `read` gave.
   * @param file The importing file, which determines package visibility.
   * @param redirected Which names need the compiler under this selection.
   * @param mode A source with only direct imports or only require calls can
   *   narrow the eligible branches. Otherwise both must be covered.
   * @evidence contracts/common.md#principled-implementation A member answers only after ruling out option redirects, earlier files and installations. Export maps must cover the possible modes. The fallback to @types searches declarations only.
   * @evidence contracts/common.md#clear-and-simple-design One predicate decides for paths, packages and builtin modules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What the manifest does not plainly name stays unanswered.
   * @evidence contracts/common.md#meaningful-documentation The parameter states both forms.
   * @evidence contracts/portability.md#os-neutral-implementation Entries are resolved against native folders.
   * @evidence contracts/performance.md#efficient-algorithms Check only candidates ahead of the first matching member. Missing node_modules folders cost one probe per ancestor across all packages. A competing package needs at most its first directory entry.
   * @evidence contracts/performance.md#reuse-equivalent-work An entry is answered once per installation scope, mode and scan. Subpaths share the same parsed manifest. Only the current scan shares filesystem probes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller drops the readings or the entire index after each scan. Each opened directory closes in finally.
   */
  export function answered(
    answers: Answers,
    specifier: string,
    file: string,
    redirected?: Rules,
    mode?: Imports["mode"],
  ): boolean {
    try {
      if (redirected?.test(specifier)) return false;
      if (path.isAbsolute(specifier)) {
        if (DIRECTORY.test(specifier))
          return directoryIndex(answers, specifier) !== undefined;
        return matchingMember(answers, path.normalize(specifier)) !== undefined;
      }
      return entryStands(answers, specifier, file, redirected, mode);
    } catch {
      // Failure to inspect an earlier candidate leaves resolution open.
      return false;
    }
  }
}

/** The selected options that affect implicit names and candidate order. */
type Rules = {
  allowJs?: boolean;
  commonJs?: boolean;
  customRoots?: boolean;
  helpers?: "all" | "auto" | "jsx" | "legacy";
  ignoreExports?: boolean;
  jsx?: string;
  node?: boolean;
  test: (specifier: string) => boolean;
};

/**
 * Keep the complete attribute list, including comments and escaped literals.
 * Leave any unfamiliar expression in the digest through the end of the file.
 */
function attributesEnd(text: string, at: number): number {
  const token = /(["'`])(?:(?!\1)[^\\]|\\[\s\S])*\1|[\w$:,]+/y;
  ++at;
  for (;;) {
    at = skipComments(text, at);
    if (text[at] === "}") return at + 1;
    token.lastIndex = at;
    if (!token.test(text)) return text.length;
    at = token.lastIndex;
  }
}

// TypeScript-Go's normalizePathForCJSResolution preserves these endings.
const DIRECTORY = /(?:[/\\]|(?:^|[/\\])\.{1,2})$/;

function relativeLocation(directory: string, specifier: string): string {
  const location = path.resolve(directory, specifier.replaceAll("\\", "/"));
  return DIRECTORY.test(specifier) && !location.endsWith(path.sep)
    ? location + path.sep
    : location;
}

/** The modules one source names. */
type Imports = {
  /** Those that bind what they import. */
  bindings: readonly string[];
  /** Whether a module package scope can still add tslib. */
  byFormat?: boolean;
  /** Prefix digest for speculative or absolute candidates (#3360, #3537). */
  context?: string;
  /** Triple-slash directives, separate from module resolution. */
  directives?: readonly Directive[];
  /** Those imported for their effects alone, silent in every source. */
  effects: readonly string[];
  /** Runtime candidates from pragmas, grouped by the compiler's JSX mode. */
  jsx?: { standard: Set<string>; dev: Set<string> };
  /** Whether the source could not be read. */
  missing: boolean;
  /** Whether every explicit module candidate uses the same syntax. */
  mode?: "require" | "static";
  /** Reference directives and the standard runtime of each JSX pragma. */
  references: readonly string[];
  /** Whether a comment may hide the report of an import. */
  suppressed: boolean;
};

type Directive = { kind: "path" | "types" | "lib"; name: string };

/** What the members of one membership answer. */
type Answers = {
  /** Only these answers depend on disk observations of one scan. */
  readings?: {
    entries: Map<ReadonlySet<string>, Map<string, boolean>>;
    present: Map<string, boolean>;
    roots: Map<string, boolean>;
    scopes: Map<string, Record<string, unknown> | undefined>;
    subpaths: Map<string, boolean>;
    texts: ParsedTexts;
  };
  /** The members' native paths. */
  members: ReadonlySet<string>;
  /** Package folders by import name and the parent of node_modules. */
  packages(): Packages;
};

type Packages = ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>;

// A shared comment can follow several words. A call has already consumed
// its parenthesis, so only the other two forms may still take one (#3074).
const EFFECT = 1;
const BINDING = 2;
const CALL = 4;
const ATTRIBUTE = 8;
const REQUIRE = 16;

// Keep the whitespace searches on one line even at U+2028 and U+2029.
const DIRECTIVE = /^[^\S\r\n\u2028\u2029]*\/\/\/.*$/gm;

/** Follow parser.extractPragmas and its directive precedence (#3558). */
function reference(
  line: string,
  directory: string,
  detach: (part: string) => string,
): Directive | undefined {
  const tag = /^\s*\/\/\/\s*<reference\b/i.exec(line);
  if (!tag) return undefined;
  const attribute = /\s*([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/iy;
  attribute.lastIndex = tag[0].length;
  const args = new Map<string, string>();
  for (let match; (match = attribute.exec(line)); )
    args.set(match[1]!.toLowerCase(), match[2] ?? match[3]!);
  if (args.get("no-default-lib") === "true") return undefined;
  for (const kind of ["types", "lib", "path"] as const) {
    const value = args.get(kind);
    if (value !== undefined)
      return {
        kind,
        name: detach(
          kind === "path"
            ? path.resolve(directory, value.replaceAll("\\", "/"))
            : value,
        ),
      };
  }
  return undefined;
}

const JSX_SOURCE =
  /@jsx(?:ImportSource\s+([^\s*]+)|Runtime\s+(automatic|classic)\b)/gi;

const SUPPRESSION = /@ts-(?:expect-error|ignore|nocheck)\b/i;

const IMPORT_WORD = Buffer.from("import");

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

/** The membership can outlive all these observations (#3071). */
function readings(answers: Answers): NonNullable<Answers["readings"]> {
  return (answers.readings ??= {
    entries: new Map(),
    present: new Map(),
    roots: new Map(),
    scopes: new Map(),
    subpaths: new Map(),
    texts: new ParsedTexts(),
  });
}

function present(answers: Answers, file: string): boolean {
  const seen = readings(answers).present;
  const known = seen.get(file);
  if (known !== undefined) return known;
  const exists = fs.statSync(file, { throwIfNoEntry: false }) !== undefined;
  seen.set(file, exists);
  return exists;
}

/**
 * A manifest or typed entry can precede a declaration at the package root. The
 * resolver tries JavaScript later (#3483). A nonempty directory could still
 * supply a subpath, so keep the two answers separate.
 */
function competing(answers: Answers, folder: string, root: boolean): boolean {
  const scan = readings(answers);
  const seen = root ? scan.roots : scan.subpaths;
  const known = seen.get(folder);
  if (known !== undefined) return known;
  const endings = root ? TYPED_ENDINGS : SCRIPT_ENDINGS;
  let possible = endings.some((suffix) => present(answers, folder + suffix));
  if (!possible && present(answers, folder)) {
    if (root) {
      const index = path.join(folder, "index");
      possible =
        present(answers, path.join(folder, "package.json")) ||
        endings.some((suffix) => present(answers, index + suffix));
    } else {
      const directory = fs.opendirSync(folder, { bufferSize: 1 });
      try {
        possible = directory.readSync() !== null;
      } finally {
        directory.closeSync();
      }
    }
  }
  seen.set(folder, possible);
  return possible;
}

/**
 * A sibling installation cannot answer this file's import (#3073).
 *
 * A bare builtin also needs to rule out an installation (#3542). A missing
 * node_modules costs one stat shared by all names. At a nearer installation
 * node_modules and @types cost one each. Each package root costs at most eight
 * probes (three file endings, directory, manifest and three index endings).
 * Subpaths cost at most six stats and one directory entry. At the indexed
 * package a plain index.d.ts needs at most seven additional stats (five beside
 * the package, two before the declaration).
 */
function entryStands(
  answers: Answers,
  specifier: string,
  file: string,
  rules: Rules | undefined,
  mode: Imports["mode"],
): boolean {
  const [, name, subpath] = /^((?:@[^/]*\/)?[^/]*)(\/.*)?$/s.exec(specifier)!;
  const builtin = isBuiltin(specifier);
  const uri = specifier.startsWith("node:");
  const scopes = uri ? undefined : answers.packages().get(name!);
  if (!scopes && !builtin) return false;
  const start = path.dirname(path.normalize(file));
  // SelfName precedes even the URI check in resolveNodeLikeWorker. It
  // stays enabled when package exports in node_modules are disabled.
  const own = scope(answers, start);
  if (own?.exports && own.name === name) return false;
  if (uri) return builtin;

  // TypeScript-Go's loadModuleFromImmediateNodeModulesDirectory checks the
  // package before @types at each level, including unindexed installations.
  const typed = name!.replace(/^@([^/]+)\//, "$1__");
  const root = subpath === undefined;
  const typedOnly = root && !builtin;
  let directory = start;
  let folders = scopes?.get(directory);
  while (!folders) {
    const modules = path.join(directory, "node_modules");
    // Even JavaScript can shadow a bare builtin when no typed member
    // answers it. Inspect nonempty installations as for subpaths.
    if (
      present(answers, modules) &&
      (competing(answers, path.join(modules, name!), typedOnly) ||
        (present(answers, path.join(modules, "@types")) &&
          competing(answers, path.join(modules, "@types", typed), typedOnly)))
    )
      return false;
    const parent = path.dirname(directory);
    // resolveFromTypeRoot runs after node_modules even with types: [].
    // The URI branch above never falls through to it (#3559).
    if (parent === directory) return builtin && !rules?.customRoots;
    directory = parent;
    folders = scopes?.get(directory);
  }
  const { entries, texts } = readings(answers);
  let known = entries.get(folders);
  if (!known) entries.set(folders, (known = new Map()));
  const modes = exportModes(mode, file, own?.type, rules);
  const key = rules?.ignoreExports
    ? "\0" + specifier
    : (rules?.node ? "node" : "") + modes + specifier;
  const cached = known.get(key);
  if (cached !== undefined) return cached;
  const modules = path.join(directory, "node_modules");
  const direct = path.join(modules, name!);
  const installed = folders.has(direct);
  const folder = installed ? direct : path.join(modules, "@types", typed);
  const answer =
    (installed || !competing(answers, direct, root)) &&
    folders.has(folder) &&
    entryAnswered(
      answers,
      folder,
      `.${subpath ?? ""}`,
      texts,
      rules,
      !installed,
      modes,
    );
  known.set(key, answer);
  return answer;
}

const IMPORT_MODE = 1;
const REQUIRE_MODE = 2;

/** Both modes remain possible when the source syntax is ambiguous. */
function exportModes(
  mode: Imports["mode"],
  file: string,
  type: unknown,
  rules: Rules | undefined,
): number {
  if (mode === "require") return REQUIRE_MODE;
  if (mode === undefined) return IMPORT_MODE | REQUIRE_MODE;
  if (/\.c[jt]s$/i.test(file)) return REQUIRE_MODE;
  if (/\.m[jt]s$/i.test(file)) return IMPORT_MODE;
  if (type === "commonjs") return REQUIRE_MODE;
  if (type === "module") return IMPORT_MODE;
  return rules?.commonJs ? REQUIRE_MODE : IMPORT_MODE;
}

/**
 * The first package boundary wins even if it exports nothing. Cache each
 * traversed folder only for this scan so a new manifest changes the answer.
 */
function scope(
  answers: Answers,
  start: string,
): Record<string, unknown> | undefined {
  const { scopes, texts } = readings(answers);
  let directory = start;
  let fields: Record<string, unknown> | undefined;
  while (!scopes.has(directory)) {
    const file = path.join(directory, "package.json");
    if (present(answers, file)) {
      fields = readJsonFile(file, texts) as Record<string, unknown>;
      break;
    }
    const parent = path.dirname(directory);
    if (directory === parent) break;
    directory = parent;
  }
  fields ??= scopes.get(directory);
  for (let base = start; ; base = path.dirname(base)) {
    scopes.set(base, fields);
    if (base === directory) return fields;
  }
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
  rules: Rules | undefined,
  declarationsOnly: boolean,
  modes: number,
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
  // loadModuleFromNearestNodeModulesDirectory tries TypeScript and
  // declarations at every ancestor before returning for JavaScript. A JS
  // member alone cannot rule out an unindexed declaration further up.
  const supplied = (target: string, field: boolean): boolean => {
    // Resolving this spelling to a file would discard directory intent.
    if (DIRECTORY.test(target)) return false;
    const location = path.resolve(folder, target);
    // @types is searched with extensionsDeclaration only. A listed
    // implementation cannot account for the adjacent declaration (#3559).
    if (declarationsOnly) {
      if (isDeclarationFile(location)) return answers.members.has(location);
      const extension = path.extname(location);
      if (extension && !/^\.[cm]?jsx?$/.test(extension)) return false;
      const stem = location.slice(0, location.length - extension.length);
      const suffix =
        extension === ".mjs"
          ? ".d.mts"
          : extension === ".cjs"
            ? ".d.cts"
            : ".d.ts";
      return answers.members.has(stem + suffix);
    }
    // loadFileNameFromPackageJSONField probes a literal TS target directly.
    // A package subpath without an export map is a source request instead.
    if (field && /\.(?:[cm]?ts|tsx)$/.test(location))
      return answers.members.has(location);
    const member = matchingMember(answers, location);
    return member !== undefined && /\.(?:[cm]?ts|tsx)$/.test(member);
  };
  if (rules?.ignoreExports || exports === undefined || exports === null) {
    if (typesVersions !== undefined) return false;
    if (
      entry === "." &&
      SCRIPT_ENDINGS.some((suffix) => present(answers, folder + suffix))
    )
      return false;
    // TypeScript-Go's getPackageFile prefers declarations to main and skips
    // an empty field (#3653). An unrelated index cannot vouch for a declared
    // target.
    const target = entry === "." ? typings || types || main || "index" : entry;
    return typeof target === "string" && supplied(target, entry === ".");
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
  // Every target still needs a member (#3409). In addition, at least one
  // branch must be active for each possible syntax. An unknown condition
  // cannot establish that, even when all its files are listed (#3559).
  const pending = [
    { target: entry === "." && own === undefined ? exports : own, modes },
  ];
  let covered = 0;
  while (pending.length) {
    const { target, modes: active } = pending.pop()!;
    if (typeof target === "string") {
      if (
        !target.startsWith("./") ||
        target.includes("*") ||
        !supplied(target, true)
      )
        return false;
      covered |= active;
    } else {
      if (typeof target !== "object" || target === null) return false;
      const alternatives = Object.entries(target);
      if (!alternatives.length) return false;
      for (const [condition, alternative] of alternatives) {
        let branch = active;
        if (!Array.isArray(target)) {
          if (condition === "import") branch &= IMPORT_MODE;
          else if (condition === "require") branch &= REQUIRE_MODE;
          else if (
            condition !== "types" &&
            condition !== "default" &&
            !(condition === "node" && rules?.node)
          )
            branch = 0;
        }
        pending.push({ target: alternative, modes: branch });
      }
    }
  }
  return covered === modes;
}

/**
 * TypeScript-Go's module/resolver.go tryAddingExtensions separates module
 * families. Only an implicit ending can also name a directory index here. A
 * more involved substitution stays a compiler question (#3409).
 */
function matchingMember(
  answers: Answers,
  location: string,
): string | undefined {
  const extension =
    /\.d\.[cm]?ts$/.exec(location)?.[0] ?? path.extname(location);
  const endings = FAMILIES.get(extension);
  if (endings)
    return firstMember(answers, location.slice(0, -extension.length), endings);
  if (answers.members.has(location)) return location;
  if (extension !== "") return undefined;
  return firstMember(answers, location, SCRIPT_ENDINGS, true);
}

/** No filesystem work until a member could spare a compiler question. */
function firstMember(
  answers: Answers,
  stem: string,
  endings: readonly string[],
  allowIndex = false,
): string | undefined {
  for (let i = 0; i < endings.length; i++) {
    const file = stem + endings[i]!;
    if (!answers.members.has(file)) continue;
    for (let j = 0; j < i; j++)
      if (present(answers, stem + endings[j]!)) return undefined;
    return file;
  }
  if (!allowIndex) return undefined;
  const index = directoryIndex(answers, stem);
  return index && endings.some((ending) => present(answers, stem + ending))
    ? undefined
    : index;
}

/** A manifest can redirect even an explicit directory request (#3537). */
function directoryIndex(answers: Answers, folder: string): string | undefined {
  const index = firstMember(
    answers,
    path.join(folder, "index"),
    SCRIPT_ENDINGS,
  );
  return index && present(answers, path.join(folder, "package.json"))
    ? undefined
    : index;
}

const TYPED_ENDINGS = [".ts", ".tsx", ".d.ts"];
const SCRIPT_ENDINGS = [...TYPED_ENDINGS, ".js", ".jsx"];
const FAMILIES = new Map([
  [".js", SCRIPT_ENDINGS],
  [".d.ts", SCRIPT_ENDINGS],
  [".jsx", [".tsx", ".ts", ".d.ts", ".jsx", ".js"]],
  [".mjs", [".mts", ".d.mts", ".mjs"]],
  [".d.mts", [".mts", ".d.mts", ".mjs"]],
  [".cjs", [".cts", ".d.cts", ".cjs"]],
  [".d.cts", [".cts", ".d.cts", ".cjs"]],
  [".json", [".d.json.ts", ".json"]],
]);
