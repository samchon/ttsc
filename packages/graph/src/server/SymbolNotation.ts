import { TtscGraphMemory } from "../model/TtscGraphMemory";

/**
 * How a question writes the name of a symbol: as an identifier of ECMAScript,
 * or as identifiers joined by dots.
 *
 * Every script has identifiers, so `주문.취소` is a name as much as `Order.cancel`
 * is. Escapes and the zero-width joiners are not read.
 *
 * Scripts without case, such as Korean, Japanese and Chinese, may write the
 * next or the previous word of the sentence directly beside a name, as in
 * `Order.cancel을` and `주문.취소를`. The characters do not show where such a name
 * ends, so the names the graph declares decide.
 *
 * @evidence contracts/common.md#principled-implementation The characters are the Unicode properties ECMAScript defines identifiers with, plus its own `$` and `_`. A name is cut only beside a letter without case, and the declared names choose the cut.
 * @evidence contracts/common.md#clear-and-simple-design Lookup, entrypoints and tour read names through these members, so no request finds one that another overlooks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No particle, language or known name is listed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what a name is, what is not read and what decides where a name ends.
 * @evidence contracts/performance.md#efficient-algorithms Each text is read once. A run without a caseless letter is a name as it stands; any other asks the symbol index for at most `LONGEST` cuts of each end.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A question is read once by the request that carries it, and the index belongs to the graph.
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
  export function dotted(graph: TtscGraphMemory, text: string): string[] {
    return (text.match(DOTTED) ?? []).flatMap((run) => {
      if (!CASELESS.test(run)) return [run];
      const parts = run.split(".");
      const first = parts[0]!;
      const middle = parts.slice(1, -1).map((part) => `${part}.`);
      const nameOf = (owner: string, member: string): string =>
        [owner, ".", ...middle, member].join("");
      const declares = (name: string): boolean =>
        graph.symbols(name).length !== 0;
      const members = startsOf(parts.at(-1)!).filter(declares);
      const owners = endsOf(first);
      for (const member of members)
        for (const owner of owners)
          if (declares(nameOf(owner, member))) return [nameOf(owner, member)];
      const cased = run.match(CASED_DOTTED);
      if (cased !== null) return cased;
      // A member of a value, or of an owner inside a namespace. Without a
      // declared member the run is prose, such as a sentence without a space.
      return members.slice(0, 1).map((member) => nameOf(first, member));
    });
  }

  /** The names a text puts before a kind, as in "the save method". */
  export function introduced(graph: TtscGraphMemory, text: string): string[] {
    return [...text.matchAll(INTRODUCED)].flatMap((match) => {
      const run = match[1]!;
      const name =
        endsOf(run).find((end) => graph.symbols(end).length !== 0) ??
        run.match(CASED_END)?.[0];
      return name === undefined ? [] : [name];
    });
  }
}

/** A letter of a script without case, and one that is only a sign there. */
const LETTER = String.raw`[\p{Lo}\p{Lm}]`;
const CASELESS = new RegExp(LETTER, "u");

const IDENTIFIER = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$]*`;

/** No identifier runs already, so a name is never entered in its middle. */
const START = String.raw`(?<![\p{ID_Continue}$])`;

const WHOLE = new RegExp(`^${IDENTIFIER}(?:\\.${IDENTIFIER})*$`, "u");

const DOTTED = new RegExp(`${START}${IDENTIFIER}(?:\\.${IDENTIFIER})+`, "gu");

const INTRODUCED = new RegExp(
  `${START}(${IDENTIFIER})\\s+(?:method|function|class|interface|type|variable)\\b`,
  "giu",
);

/** An identifier up to the caseless letters around it. */
const CASED_CHARACTER = String.raw`(?!${LETTER})[\p{ID_Continue}$]`;
const CASED = String.raw`(?<!${CASED_CHARACTER})(?!${LETTER})[\p{ID_Start}$_](?:${CASED_CHARACTER})*`;
const CASED_DOTTED = new RegExp(`${CASED}(?:\\.${CASED})+`, "gu");
const CASED_END = new RegExp(`${CASED}$`, "u");

/** A longer beginning or end of a written word is not asked for as a name. */
const LONGEST = 256;

/** The word, and its beginnings before a caseless letter, longest first. */
function startsOf(word: string): string[] {
  const out: string[] = [];
  for (const { index } of word.slice(0, LONGEST).matchAll(CASELESS_LETTERS))
    if (index !== 0) out.push(word.slice(0, index));
  out.push(word);
  return out.reverse();
}

/** The word, and its ends behind a caseless letter, longest first. */
function endsOf(word: string): string[] {
  const out = [word];
  const skipped = Math.max(0, word.length - LONGEST);
  for (const match of word.slice(skipped).matchAll(CASELESS_LETTERS)) {
    const end = word.slice(skipped + match.index + match[0].length);
    if (WHOLE.test(end)) out.push(end);
  }
  return out;
}

const CASELESS_LETTERS = new RegExp(String.raw`${LETTER}\p{M}*`, "gu");
