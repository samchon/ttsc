import fs from "node:fs";
import path from "node:path";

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
 * @evidence contracts/common.md#principled-implementation Every quoted text counts, so each form of import, type reference and augmentation is covered without telling them apart.
 * @evidence contracts/common.md#clear-and-simple-design One question about names; the topology decides what follows.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A text that cannot be read names every package instead of none.
 * @evidence contracts/common.md#meaningful-documentation The prose states what names a package and which are looked for without a name.
 * @evidence contracts/portability.md#os-neutral-implementation Names are compared in lower case, which can only keep one package more.
 * @evidence contracts/performance.md#efficient-algorithms One pass over each text, then one lookup per member and asked name.
 * @evidence contracts/performance.md#reuse-equivalent-work A member is read again only when its fingerprint moved.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The names of present members are kept until `forget`, as copies that refer to no part of a text.
 */
export class InstalledNames {
  private texts = new Map<string, Text>();

  /**
   * Those of the given packages an installed member can look for.
   *
   * @param names The packages, as an import names them.
   * @param files The members by key.
   * @param fingerprintOf What stands for a member's bytes, as last observed.
   * @evidence contracts/common.md#principled-implementation A name is dropped only when every installed member's text was read and names it nowhere.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the members removes what each names from the open question.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read answers for every name.
   * @evidence contracts/common.md#meaningful-documentation The parameters state how names and bytes are given.
   * @evidence contracts/portability.md#os-neutral-implementation Members are native paths.
   * @evidence contracts/performance.md#efficient-algorithms The pass ends once every name is found.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged members answer from the names kept.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Departed members are dropped by a pass that reaches the end.
   */
  public among(
    names: Iterable<string>,
    files: ReadonlyMap<string, string>,
    fingerprintOf: (key: string) => string | undefined,
  ): Set<string> {
    const named = new Set<string>();
    const open = new Map<string, readonly string[]>();
    for (const name of names)
      if (name.toLowerCase().startsWith("@typescript/")) named.add(name);
      else open.set(name, spellingsOf(name.toLowerCase()));
    const texts = new Map<string, Text>();
    for (const [key, file] of files) {
      if (open.size === 0) return named;
      if (!file.split(path.sep).includes("node_modules")) continue;
      const fingerprint = fingerprintOf(key);
      let text = this.texts.get(key);
      if (text === undefined || text.fingerprint !== fingerprint) {
        text = { fingerprint, names: namesIn(file) };
        if (fingerprint !== undefined) this.texts.set(key, text);
      }
      texts.set(key, text);
      const mapped = text.names?.has("#") === true ? manifestNames(file) : NONE;
      for (const [name, spellings] of open)
        if (
          text.names === undefined ||
          mapped === undefined ||
          /\.[jt]sx$/i.test(file) ||
          spellings.some(
            (spelling) => text.names!.has(spelling) || mapped.has(spelling),
          )
        ) {
          named.add(name);
          open.delete(name);
        }
    }
    this.texts = texts;
    return named;
  }

  /**
   * Drop the names read so far. The next question reads the members again.
   *
   * @evidence contracts/common.md#principled-implementation Nothing is asked while no package waits, so nothing has to be kept.
   * @evidence contracts/common.md#clear-and-simple-design One assignment.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial state remains.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the next question costs.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Dropping ends the reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every kept name is released.
   */
  public forget(): void {
    if (this.texts.size !== 0) this.texts = new Map();
  }
}

/** The packages one text names, or none known when it could not be read. */
type Text = {
  fingerprint: string | undefined;
  names: ReadonlySet<string> | undefined;
};

const NONE: ReadonlySet<string> = new Set();

/** The package at the start of a quoted text, or `#` for an import of `#name`. */
const QUOTED =
  /(["'`])(#|(?:@[\w.~-]+\/)?[\w.~-]+(?![\w.~-]))[^"'`\r\n]*(?=\1)/g;

function namesIn(file: string): ReadonlySet<string> | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const names = new Set<string>();
  for (const match of text.matchAll(QUOTED)) {
    const name = match[2]!.toLowerCase();
    if (!names.has(name)) names.add(detachText(name));
  }
  return names;
}

/** What the manifest nearest to a file names. */
function manifestNames(file: string): ReadonlySet<string> | undefined {
  for (let directory = path.dirname(file); ; ) {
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
