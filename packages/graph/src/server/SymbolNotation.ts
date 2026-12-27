/**
 * How a question writes the name of a symbol: as an identifier of ECMAScript,
 * or as identifiers joined by dots.
 *
 * Every script has identifiers, so `주문.취소` is a name as much as `Order.cancel`
 * is. Escapes and the zero-width joiners are not read.
 *
 * @evidence contracts/common.md#principled-implementation The characters are the Unicode properties ECMAScript defines identifiers with, plus its own `$` and `_`.
 * @evidence contracts/common.md#clear-and-simple-design Lookup, entrypoints and tour read names through these members, so no request finds one that another overlooks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No script, language or known name is listed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what a name is and what is not read.
 * @evidence contracts/performance.md#efficient-algorithms A name starts only where no identifier runs already, so each text is read once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A question is read once by the request that carries it.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names transfer to the caller and nothing is retained.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation reads a text in memory; no file, path or process.
 */
export namespace SymbolNotation {
  /** The names a text puts between backticks. Other quoted text is no name. */
  export function quoted(text: string): string[] {
    return [...text.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1]!.trim())
      .filter((name) => WHOLE.test(name));
  }

  /** The names of two or more parts a text holds, quoted or not. */
  export function dotted(text: string): string[] {
    return text.match(DOTTED) ?? [];
  }

  /** The names a text puts before a kind, as in "the save method". */
  export function introduced(text: string): string[] {
    return [...text.matchAll(INTRODUCED)].map((match) => match[1]!);
  }
}

const IDENTIFIER = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$]*`;

/** No identifier runs already, so a name is never entered in its middle. */
const START = String.raw`(?<![\p{ID_Continue}$])`;

const WHOLE = new RegExp(`^${IDENTIFIER}(?:\\.${IDENTIFIER})*$`, "u");

const DOTTED = new RegExp(`${START}${IDENTIFIER}(?:\\.${IDENTIFIER})+`, "gu");

const INTRODUCED = new RegExp(
  `${START}(${IDENTIFIER})\\s+(?:method|function|class|interface|type|variable)\\b`,
  "giu",
);
