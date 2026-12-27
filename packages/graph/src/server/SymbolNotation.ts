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
 * @evidence contracts/performance.md#efficient-algorithms Each member reads a text once. A run without a caseless letter is a name as it stands; any other is cut only within `LONGEST` characters of an end, and each member states how often it asks the symbol index.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No answer is kept, because a question is short and seldom repeats; the index they ask belongs to the graph.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names transfer to the caller and nothing is retained.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation reads a text in memory; no file, path or process.
 */
export namespace SymbolNotation {
  /**
   * The names a text puts between backticks. Other quoted text is no name.
   *
   * @evidence contracts/common.md#principled-implementation Backticks mark where a name starts and ends, so nothing is cut. The trimmed text counts only when all of it is an identifier or identifiers joined by dots.
   * @evidence contracts/common.md#clear-and-simple-design Lookup and entrypoints take the names from here; it needs no graph, because the writer has set both ends.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The syntax of identifiers decides alone; no name or caller is special.
   * @evidence contracts/common.md#meaningful-documentation The headline states which text counts and which does not, and the namespace defines a name.
   * @evidence contracts/performance.md#efficient-algorithms One pass pairs the backticks and one anchored test reads each quoted text, so the cost follows the length of the text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One reading of a short text; no answer is kept.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names transfer to the caller and nothing is retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Reads a text in memory; no file, path or process.
   */
  export function quoted(text: string): string[] {
    return [...text.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1]!.trim())
      .filter((name) => WHOLE.test(name));
  }

  /**
   * The names of two or more parts a text holds, quoted or not.
   *
   * A run without a caseless letter is a name as it stands. In any other, the
   * longest declared member with the longest owner that declares it is the
   * name. Without such a pair, the parts with case are, and then a declared
   * member behind the owner as written. A run with none of these is prose.
   *
   * @evidence contracts/common.md#principled-implementation Words of the sentence can touch only the outer ends of a run, so only its first and last part are cut, and only beside a caseless letter. The declared names choose the cut, longest first, so a particle that belongs to a longer name stays in it.
   * @evidence contracts/common.md#clear-and-simple-design Lookup, entrypoints and tour take the dotted names from here; the graph is a parameter because only it knows where a name ends.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No particle, language or known name is listed, and a run without a declared name keeps the reading of its parts with case.
   * @evidence contracts/common.md#meaningful-documentation Native prose gives the order of the readings, and a comment beside the last one tells why its member must be declared.
   * @evidence contracts/performance.md#efficient-algorithms One pass finds the runs. A run with a caseless letter asks the symbol index once for each cut of its member, and once for each cut of its owner per declared member. `LONGEST` bounds the cuts of each end; the names that one written member starts with are few, though nothing else bounds the pairs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work No answer is kept. A tour reads its question twice, for the mentions and to learn whether it names a symbol, and the cost of each follows the question, not the graph.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names transfer to the caller and nothing is retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Reads a text in memory; no file, path or process.
   */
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

  /**
   * The names a text puts before a kind, as in "the save method".
   *
   * The longest end of the word that the graph declares is the name. Without
   * one it is the end written with case, and a word with neither gives none.
   *
   * @evidence contracts/common.md#principled-implementation The kind follows behind a space, so only the front of the word can touch the sentence, and only its ends are asked for. The declared names choose, longest first.
   * @evidence contracts/common.md#clear-and-simple-design Only lookup reads this form, because it ranks by the kind that the same words name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The kinds are the English words for the declarations a graph holds, not names of a project; no particle or language is listed.
   * @evidence contracts/common.md#meaningful-documentation Native prose shows the form by example and states both readings and the case without a name.
   * @evidence contracts/performance.md#efficient-algorithms One pass finds the words before a kind, and each asks the symbol index once for the word and for each of its ends, which `LONGEST` bounds.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A lookup reads its question once; no answer is kept.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names transfer to the caller and nothing is retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Reads a text in memory; no file, path or process.
   */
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
