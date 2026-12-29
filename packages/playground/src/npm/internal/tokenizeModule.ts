import { ModuleLexicalContext } from "./ModuleLexicalContext";
import type { ModuleToken } from "./ModuleToken";
import { isLineTerminator } from "./isLineTerminator";
import { readQuotedString } from "./readQuotedString";

/**
 * Split a module into the coarse tokens the search for specifiers needs.
 *
 * Comments are dropped, and a string, number or regular expression becomes one
 * token, so nothing inside them looks like code. The text of a template is no
 * code either, but its substitutions are. They are read in place, in the same
 * pass as the code around them, however deep templates are nested.
 *
 * @evidence contracts/common.md#principled-implementation ModuleLexicalContext decides each slash and brace from the grammar, and this function finds where each token ends.
 * @evidence contracts/common.md#clear-and-simple-design One loop reads the source once. The end of a substitution comes from the same frames that decide its slashes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A literal that is malformed or still open gives no value, and the source behind it is still read.
 * @evidence contracts/common.md#meaningful-documentation The prose states which text is dropped, which is opaque and how a substitution is read.
 */
export function tokenizeModule(source: string): readonly ModuleToken[] {
  const context = new ModuleLexicalContext();
  let lineBreak = false;
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    const next = source[i + 1] ?? "";
    if (/\s/.test(c)) {
      lineBreak ||= isLineTerminator(c);
      i++;
      continue;
    }
    if (c === "/" && next === "/") {
      i += 2;
      while (i < source.length && !isLineTerminator(source[i]!)) i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close < 0 ? source.length : close + 2;
      // A comment over several lines counts as a line break.
      for (; i < end; i++) lineBreak ||= isLineTerminator(source[i]!);
      continue;
    }
    const followsLineBreak = lineBreak;
    lineBreak = false;

    if (c === "/" && context.regexAllowed) {
      i = skipRegularExpression(source, i);
      context.pushLiteral({ kind: "other" });
    } else if (c === '"' || c === "'") {
      const { end, value } = readQuotedString(source, i, c);
      context.pushLiteral(
        value === null ? { kind: "other" } : { kind: "string", value },
      );
      i = end;
    } else if (c === "`") i = readTemplateText(source, i + 1, context, true);
    else if (c === "}") {
      i++;
      if (context.closeBrace()) i = readTemplateText(source, i, context, false);
    } else if (isIdentifierStart(c)) {
      const start = i++;
      while (i < source.length && isIdentifierPart(source[i]!)) i++;
      context.pushWord(source.slice(start, i));
    } else if (isDigit(c) || (c === "." && isDigit(next))) {
      i++;
      while (i < source.length && /[0-9a-fA-FxXoObBeE._]/.test(source[i]!)) i++;
      context.pushLiteral({ kind: "other" });
    } else {
      const value = readPunctuation(source, i);
      context.pushPunct(value, followsLineBreak);
      i += value.length;
    }
  }
  return context.tokens;
}

/**
 * Read the text of a template up to its end or its next substitution, which it
 * opens.
 *
 * @param start The index behind the backtick or behind a substitution.
 * @param whole Whether no substitution came before. A text without any, and
 *   without an escape, is a static string.
 * @returns The index of the code that follows.
 */
function readTemplateText(
  source: string,
  start: number,
  context: ModuleLexicalContext,
  whole: boolean,
): number {
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      escaped = true;
      i++;
    } else if (c === "`") {
      context.pushLiteral(
        whole && !escaped
          ? { kind: "string", value: source.slice(start, i), template: true }
          : { kind: "other" },
      );
      return i + 1;
    } else if (c === "$" && source[i + 1] === "{") {
      context.pushLiteral({ kind: "other" });
      context.openSubstitution();
      return i + 2;
    }
  }
  context.pushLiteral({ kind: "other" });
  return source.length;
}

/** The punctuation at `index`, as long as ModuleLexicalContext tells it apart. */
function readPunctuation(source: string, index: number): string {
  if (source.startsWith("...", index)) return "...";
  const pair = source.slice(index, index + 2);
  // `a?.5:b` is a conditional with a number.
  if (pair === "?.") return isDigit(source[index + 2] ?? "") ? "?" : pair;
  return COMPOUND_PUNCTUATION.has(pair) ? pair : source[index]!;
}

const COMPOUND_PUNCTUATION: ReadonlySet<string> = new Set([
  "=>",
  "??",
  "++",
  "--",
]);

function isDigit(character: string): boolean {
  return character >= "0" && character <= "9";
}

/** Outside ASCII, every character of code but a space belongs to a name. */
function isIdentifierStart(character: string): boolean {
  return (
    /[A-Za-z_$]/.test(character) ||
    (character > "\x7f" && !/\s/.test(character))
  );
}

function isIdentifierPart(character: string): boolean {
  return isIdentifierStart(character) || isDigit(character);
}

function skipRegularExpression(source: string, start: number): number {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const character = source[index]!;
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (isLineTerminator(character)) break;
    if (character === "[") inClass = true;
    else if (character === "]") inClass = false;
    else if (character === "/" && !inClass) {
      index++;
      break;
    }
    index++;
  }
  while (index < source.length && isIdentifierPart(source[index]!)) index++;
  return index;
}
