/**
 * Split an identifier or phrase into lowercase words: CamelCase, snake, dotted,
 * and space boundaries all break, so `getHTTPResponse`, `find_by_id`, and
 * `OrderService.create` split the way a query would.
 *
 * Letters of every script count. One that has no case, such as Korean or
 * Japanese, cannot show by a capital where a word starts, so each step between
 * its letters and other letters or digits ends one: `get가격` holds `get` and
 * `가격`.
 *
 * @evidence contracts/common.md#principled-implementation A lower-to-upper step, the last capital of an acronym, a step between caseless letters and other letters or digits and every character that is no letter, mark or digit end a word, which are the boundaries identifiers are written with.
 * @evidence contracts/common.md#clear-and-simple-design Queries, names and paths share one splitter, so both sides of a comparison have the same words.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No word list or known name decides a boundary.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the boundaries by example.
 * @evidence contracts/performance.md#efficient-algorithms A fixed number of passes reads the text; no boundary is searched for again from each letter of a run.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The words belong to the caller, which knows how often it needs them.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The words transfer to the caller and nothing is retained.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation splits a text in memory; a path is only read as one.
 */
export function identifierWords(text: string): string[] {
  // Nearly every name is ASCII, where these two expressions say the same.
  const words = NON_ASCII.test(text)
    ? text.replace(WORD_START, " ").split(/[^\p{L}\p{M}\p{N}]+/u)
    : text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, " ")
        .split(/[^a-zA-Z0-9]+/);
  return words
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

/**
 * The split of a name that is asked only when a part of it can match.
 *
 * @evidence contracts/common.md#principled-implementation A word is contained in the lowercased name, so a part that no name contains is in no word either.
 * @evidence contracts/common.md#clear-and-simple-design Every ranking asks the one member, and each states only which parts its matches must have.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The parts are necessary for a match by the caller's own rule; no match is given up for speed.
 * @evidence contracts/common.md#meaningful-documentation The headline states the condition, and the member why the other names have no words and what the caller owes.
 * @evidence contracts/performance.md#efficient-algorithms A name without a part costs one search for each part instead of the split.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the words if it asks about a name again.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The words transfer to the caller and nothing is retained.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation compares texts in memory.
 */
export namespace identifierWords {
  /**
   * The words of a name that holds one of these parts, and none for any other
   * name.
   *
   * A word is a piece of the lowercased name, so a name without a part of the
   * searched words has no word that could match them. That is nearly every name
   * of a project, and a ranking asks about them all.
   *
   * @param name The name as it is written.
   * @param lowered The same name in lowercase, which every ranking has already.
   * @param parts Lowercase texts, one of which each matching word contains.
   */
  export function matching(
    name: string,
    lowered: string,
    parts: readonly string[],
  ): readonly string[] {
    return parts.some((part) => lowered.includes(part))
      ? identifierWords(name)
      : NO_WORDS;
  }
}

const NO_WORDS: readonly string[] = [];

const NON_ASCII = /\P{ASCII}/u;

/**
 * The places inside a run of letters and digits where a word starts. Each looks
 * ahead first, so the marks behind it are read only where one can be.
 */
const WORD_START = new RegExp(
  [
    // `getName`, `v2Name`
    String.raw`(?=\p{Lu})(?<=[\p{Ll}\p{N}]\p{M}*)`,
    // `HTTPResponse`
    String.raw`(?=\p{Lu}\p{M}*\p{Ll})(?<=\p{Lu}\p{M}*)`,
    // `가격Service`, `가격2`
    String.raw`(?=[\p{LC}\p{N}])(?<=[\p{Lo}\p{Lm}]\p{M}*)`,
    // `get가격`, `save2를`
    String.raw`(?=[\p{Lo}\p{Lm}])(?<=[\p{LC}\p{N}]\p{M}*)`,
  ].join("|"),
  "gu",
);
