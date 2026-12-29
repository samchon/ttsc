import fs from "node:fs";
import path from "node:path";

import { SourceImports } from "../../../compiler/internal/input/SourceImports";
import { compilerInputTextBytes } from "../../../compiler/internal/input/compilerInputTextHash";
import { literalName } from "../../../compiler/internal/input/literalName";
import { isDeclarationFile } from "../../../compiler/internal/isDeclarationFile";
import { detachText } from "../../../internal/detachText";

/**
 * Tell which packages the Program's installed members can look for
 * (samchon/ttsc#2595).
 *
 * `skipLibCheck` reports no import of an installed declaration, and its package
 * need not list what it imports. Explicit imports stand between quotes in the
 * member or in the manifest an import of `#name` leads through. Imports of the
 * project's own sources have places of their own (`UnresolvedImportWatch`).
 *
 * The compiler can also request JSX runtimes, emitted helpers from `tslib` and
 * library replacements under `@typescript` without a quoted import.
 *
 * @evidence contracts/common.md#principled-implementation Quoted names count across imports, references and augmentations. Declarations and manifests use the compiler's byte order and literal escapes.
 * @evidence contracts/common.md#clear-and-simple-design One question about names; the topology decides what follows.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A text that cannot be read names every package instead of none.
 * @evidence contracts/common.md#meaningful-documentation The prose states what names a package and which are looked for without a name.
 * @evidence contracts/portability.md#os-neutral-implementation Names are compared in lower case, which can only keep one package more.
 * @evidence contracts/performance.md#efficient-algorithms A delimiter scan parses only escaped literals. A spelling index avoids comparing every package with every member. Mapped imports share each manifest reading per question.
 * @evidence contracts/performance.md#reuse-equivalent-work A successful member reading lasts for its fingerprint. A manifest can change independently and is checked again for mapped imports.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each distinct cached name is copied out of its declaration and leaves with its member or on forget.
 */
export class InstalledNames {
  private readonly texts = new Map<string, Text>();
  private members: ReadonlyMap<string, string> | undefined;

  /** @param detach Copy a name that is kept out of the text it was read from. */
  public constructor(
    private readonly detach: (part: string) => string = detachText,
  ) {}

  /**
   * Those of the given packages an installed member can look for.
   *
   * @param names The packages, as an import names them.
   * @param files The members by key. One map stands for one membership.
   * @param fingerprintOf What stands for a member's bytes, as last observed.
   * @param rules The current selection's implicit imports, independent of the
   *   cached member text.
   * @evidence contracts/common.md#principled-implementation A name is dropped only after accounting for text, mappings, runtime candidates and compiler helpers.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the members removes what each names from the open question.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read answers for every name.
   * @evidence contracts/common.md#meaningful-documentation The parameters state how names and bytes are given.
   * @evidence contracts/portability.md#os-neutral-implementation Members are native paths.
   * @evidence contracts/performance.md#efficient-algorithms A change of membership visits the cache once. The scan ends once every name is found.
   * @evidence contracts/performance.md#reuse-equivalent-work Only a successful read under a known fingerprint answers a later query.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The current member map is shared with the watch. Departed entries leave before any early return.
   */
  public among(
    names: Iterable<string>,
    files: ReadonlyMap<string, string>,
    fingerprintOf: (key: string) => string | undefined,
    rules?: ReturnType<typeof SourceImports.redirects>,
  ): Set<string> {
    if (this.members !== files) {
      for (const key of this.texts.keys())
        if (this.members?.get(key) !== files.get(key)) this.texts.delete(key);
      this.members = files;
    }
    const requested = new Set(names);
    const named = new Set<string>();
    const candidates = new Map<string, string[]>();
    for (const name of requested) {
      const lower = name.toLowerCase();
      if (lower.startsWith("@typescript/")) named.add(name);
      else
        for (const spelling of spellingsOf(lower)) {
          const matching = candidates.get(spelling);
          if (matching) matching.push(name);
          else candidates.set(spelling, [name]);
        }
    }
    const include = (spelling: string): void => {
      const matching = candidates.get(spelling);
      if (!matching) return;
      for (const name of matching) named.add(name);
      candidates.delete(spelling);
    };
    const includeAll = (imports: ReadonlySet<string>): void => {
      // A warm declaration can name many more packages than arrived.
      if (imports.size <= candidates.size)
        for (const spelling of imports) include(spelling);
      else
        for (const spelling of candidates.keys())
          if (imports.has(spelling)) include(spelling);
    };
    const manifests = new Set<string>();
    for (const [key, file] of files) {
      if (named.size === requested.size) return requested;
      if (!file.split(path.sep).includes("node_modules")) continue;
      if (!rules && /\.[jt]sx$/i.test(file)) return requested;
      // A package scope or module detection can make an apparent TS script
      // external. Declarations never receive helpers (#3560).
      if (
        rules?.helpers &&
        /\.[cm]?[jt]sx?$/i.test(file) &&
        !isDeclarationFile(file)
      )
        include("tslib");
      const runtime = SourceImports.runtime(file, rules?.jsx);
      const implicit = runtime && PACKAGE.exec(runtime)?.[1]?.toLowerCase();
      if (implicit) include(implicit);
      if (named.size === requested.size) return requested;
      const fingerprint = fingerprintOf(key);
      const prior = this.texts.get(key);
      const hit = prior !== undefined && prior.fingerprint === fingerprint;
      const imports = hit
        ? prior.names
        : namesIn(file, fingerprint ? this.detach : undefined);
      if (!hit) {
        if (fingerprint && imports !== undefined)
          this.texts.set(key, { fingerprint, names: imports });
        else this.texts.delete(key);
      }
      if (imports === undefined) return requested;
      includeAll(imports);
      if (implicit !== "#" && !imports.has("#")) continue;
      const mapped = manifestNames(file, manifests);
      if (mapped === undefined) return requested;
      includeAll(mapped);
    }
    for (const name of requested) if (!named.has(name)) requested.delete(name);
    return requested;
  }

  /**
   * Drop the names read so far. The next question reads the members again.
   *
   * @evidence contracts/common.md#principled-implementation Nothing is asked while no package waits, so nothing has to be kept.
   * @evidence contracts/common.md#clear-and-simple-design The member map and its readings leave together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial state remains.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the next question costs.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Dropping ends the reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every kept name is released.
   */
  public forget(): void {
    this.members = undefined;
    if (this.texts.size !== 0) this.texts.clear();
  }
}

/** The packages one successfully read text names. */
type Text = {
  fingerprint: string;
  names: ReadonlySet<string>;
};

const NONE: ReadonlySet<string> = new Set();

// Pair each delimiter independently. Prose can supply an apparent opening
// quote, and a different quote can be part of a real name (#3560).
const DELIMITER = /\\(?:\r\n|[\s\S])|["'`\r\n]/g;

/** The package at the start of a decoded text, or `#` for a mapped import. */
const PACKAGE = /^(#|(?:@[\w.~-]+\/)?[\w.~-]+)/;

function namesIn(
  file: string,
  detach?: (part: string) => string,
): ReadonlySet<string> | undefined {
  let text: string;
  try {
    text = compilerInputTextBytes(fs.readFileSync(file)).toString("utf8");
  } catch {
    return undefined;
  }
  const names = new Set<string>();
  const add = (value: string): void => {
    const name = PACKAGE.exec(value)?.[1]?.toLowerCase();
    if (name === undefined) return;
    // Lowercasing an already lowercase match can keep its source (#3069).
    if (!names.has(name)) names.add(detach ? detach(name) : name);
  };
  const opened = new Map<string, number>();
  for (const match of text.matchAll(DELIMITER)) {
    const quote = match[0];
    if (quote[0] === "\\") continue;
    if (quote === "\r" || quote === "\n") {
      opened.delete('"');
      opened.delete("'");
      continue;
    }
    const start = opened.get(quote);
    opened.set(quote, match.index);
    if (start === undefined || start + 1 === match.index) continue;
    const raw = text.slice(start + 1, match.index);
    add(
      raw.includes("\\")
        ? literalName(text.slice(start, match.index + 1), raw)
        : raw,
    );
  }
  if (/\.(?:[cm]?jsx?|tsx)$/i.test(file))
    for (const base of SourceImports.pragmas(text)) add(base);
  return names;
}

/** Add each nearest manifest's names only once per question. */
function manifestNames(
  file: string,
  visited: Set<string>,
): ReadonlySet<string> | undefined {
  for (let directory = path.dirname(file); ; ) {
    if (visited.has(directory)) return NONE;
    visited.add(directory);
    const manifest = path.join(directory, "package.json");
    if (fs.existsSync(manifest)) return namesIn(manifest);
    const parent = path.dirname(directory);
    if (parent === directory) return NONE;
    directory = parent;
  }
}

/** The names an import can find a package by: `@types/a__b` serves `@a/b`. */
function spellingsOf(name: string): readonly string[] {
  if (!name.startsWith("@types/")) return [name];
  const typed = name.slice("@types/".length);
  return [name, typed.includes("__") ? `@${typed.replace("__", "/")}` : typed];
}
