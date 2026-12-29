import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { identifierWords } from "./identifierWords";

/**
 * The words of a text that a name of the graph can be ranked by.
 *
 * A word of a script with case is a term as it stands. A script without case,
 * such as Korean, Japanese or Chinese, may write other words of the sentence
 * directly beside a name: `주문을` asks for `주문`. There the terms are the pieces
 * that names or paths of the graph hold, and the rest is no term. A single
 * letter is a piece only when it is a whole word of a name.
 *
 * @evidence contracts/common.md#principled-implementation Characters do not separate a name from the particle behind it, so the names of the graph do: a word that a name holds stays whole, and any other gives its longest pieces, whole words of names first.
 * @evidence contracts/common.md#clear-and-simple-design Lookup and tour share one reading, on the words the names themselves are split into.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No particle or stop word is listed, and no language is recognized.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what becomes a term and what does not, by example.
 * @evidence contracts/performance.md#efficient-algorithms A text without a caseless letter asks nothing of the graph. For any other, a piece grows letter by letter while a name holds it, so no start is read further than the longest word of a name.
 * @evidence contracts/performance.md#reuse-equivalent-work The caseless words of the names are collected once per graph.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The WeakMap keeps the words while their graph is reachable, and only words with a caseless letter.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation compares texts in memory; paths are words like names.
 */
export function searchTerms(graph: TtscGraphMemory, text: string): string[] {
  return identifierWords(text).flatMap((word) =>
    CASELESS.test(word) ? piecesOf(word, caselessWordsOf(graph)) : [word],
  );
}

const CASELESS = /[\p{Lo}\p{Lm}]/u;

/** The words of a graph's names and paths that have a caseless letter. */
interface ICaselessWords {
  words: ReadonlySet<string>;

  /** The same words in one text, each on its line. */
  text: string;
}

const cache = new WeakMap<TtscGraphMemory, ICaselessWords>();

function caselessWordsOf(graph: TtscGraphMemory): ICaselessWords {
  const cached = cache.get(graph);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  for (const node of graph.nodes)
    for (const name of [node.name, node.qualifiedName, node.file])
      if (name !== undefined && CASELESS.test(name)) names.add(name);
  const words = new Set<string>();
  for (const name of names)
    for (const word of identifierWords(name))
      if (CASELESS.test(word)) words.add(word);
  const created = { words, text: [...words].join("\n") };
  cache.set(graph, created);
  return created;
}

function piecesOf(word: string, { words, text }: ICaselessWords): string[] {
  if (words.size === 0) return [];
  const letters = [...word];
  if (letters.length === 1) return words.has(word) ? [word] : [];
  if (text.includes(word)) return [word];
  const out: string[] = [];
  for (let start = 0; start < letters.length; ) {
    let held = "";
    let whole = "";
    for (let end = start; end < letters.length; end++) {
      const longer = held + letters[end]!;
      if (!text.includes(longer)) break;
      held = longer;
      if (words.has(held)) whole = held;
    }
    const piece = whole !== "" ? whole : held;
    const length = [...piece].length;
    if (whole !== "" || length > 1) {
      out.push(piece);
      start += length;
    } else start++;
  }
  return out;
}
