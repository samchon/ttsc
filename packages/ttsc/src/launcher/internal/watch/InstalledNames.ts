import fs from "node:fs";
import path from "node:path";

import { compilerInputTextBytes } from "../../../compiler/internal/input/compilerInputTextHash";
import { literalName } from "../../../compiler/internal/input/literalName";
import { detachText } from "../../../internal/detachText";

/**
 * Tell which packages the Program's installed members can look for
 * (samchon/ttsc#2595).
 *
 * `skipLibCheck` reports no import of an installed declaration, and its package
 * need not list what it imports. But whatever it imports stands between quotes
 * in its text, or in the manifest an import of `#name` leads through. A package
 * neither names is asked for by no installed member. Imports of the project's
 * own sources have places of their own (`UnresolvedImportWatch`).
 *
 * Two kinds of packages are looked for without a word: the runtime of JSX, and
 * the `@typescript/lib-*` ones that replace a library file.
 *
 * @evidence contracts/common.md#principled-implementation Quoted names count across imports, references and augmentations. Declarations and manifests use the compiler's byte order and literal escapes.
 * @evidence contracts/common.md#clear-and-simple-design One question about names; the topology decides what follows.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A text that cannot be read names every package instead of none.
 * @evidence contracts/common.md#meaningful-documentation The prose states what names a package and which are looked for without a name.
 * @evidence contracts/portability.md#os-neutral-implementation Names are compared in lower case, which can only keep one package more.
 * @evidence contracts/performance.md#efficient-algorithms One scan of each decoded text parses only escaped literals. Each member checks only the names still in question.
 * @evidence contracts/performance.md#reuse-equivalent-work A successful member reading lasts for its fingerprint. A manifest can change independently and is checked again for mapped imports.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each distinct cached name is copied out of its declaration and leaves with its member or on forget.
 */
export class InstalledNames {
  private readonly texts = new Map<string, Text>();
  private members: ReadonlyMap<string, string> | undefined;

  /**
   * Those of the given packages an installed member can look for.
   *
   * @param names The packages, as an import names them.
   * @param files The members by key. One map stands for one membership.
   * @param fingerprintOf What stands for a member's bytes, as last observed.
   * @evidence contracts/common.md#principled-implementation A name is dropped only when every installed member's text was read and names it nowhere.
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
  ): Set<string> {
    if (this.members !== files) {
      for (const key of this.texts.keys())
        if (this.members?.get(key) !== files.get(key)) this.texts.delete(key);
      this.members = files;
    }
    const named = new Set<string>();
    const open = new Map<string, readonly string[]>();
    for (const name of names)
      if (name.toLowerCase().startsWith("@typescript/")) named.add(name);
      else open.set(name, spellingsOf(name.toLowerCase()));
    for (const [key, file] of files) {
      if (open.size === 0) return named;
      if (!file.split(path.sep).includes("node_modules")) continue;
      const fingerprint = fingerprintOf(key);
      const prior = this.texts.get(key);
      const hit = prior !== undefined && prior.fingerprint === fingerprint;
      const imports = hit ? prior.names : namesIn(file, !!fingerprint);
      if (!hit) {
        if (fingerprint && imports !== undefined)
          this.texts.set(key, { fingerprint, names: imports });
        else this.texts.delete(key);
      }
      const mapped = imports?.has("#") === true ? manifestNames(file) : NONE;
      for (const [name, spellings] of open)
        if (
          imports === undefined ||
          mapped === undefined ||
          /\.[jt]sx$/i.test(file) ||
          spellings.some(
            (spelling) => imports.has(spelling) || mapped.has(spelling),
          )
        ) {
          named.add(name);
          open.delete(name);
        }
    }
    return named;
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

// Leave the closing quote available as an opener. The first one might have
// been punctuation in prose. Only a backslash can continue onto another line.
const QUOTED = /(["'`])((?:[^"'`\\\r\n]|\\(?:\r\n|[\s\S]))+)(?=\1)/g;

/** The package at the start of a decoded text, or `#` for a mapped import. */
const PACKAGE = /^(#|(?:@[\w.~-]+\/)?[\w.~-]+)/;

function namesIn(file: string, keep: boolean): ReadonlySet<string> | undefined {
  let text: string;
  try {
    text = compilerInputTextBytes(fs.readFileSync(file)).toString("utf8");
  } catch {
    return undefined;
  }
  const names = new Set<string>();
  // Lowercasing an already lowercase match can keep its source (#3069).
  for (const match of text.matchAll(QUOTED)) {
    const raw = match[2]!;
    const value = raw.includes("\\")
      ? literalName(match[0] + match[1]!, raw)
      : raw;
    const name = PACKAGE.exec(value)?.[1]?.toLowerCase();
    if (name === undefined) continue;
    if (!names.has(name)) names.add(keep ? detachText(name) : name);
  }
  return names;
}

/** What the manifest nearest to a file names. */
function manifestNames(file: string): ReadonlySet<string> | undefined {
  for (let directory = path.dirname(file); ; ) {
    const manifest = path.join(directory, "package.json");
    if (fs.existsSync(manifest)) return namesIn(manifest, false);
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
