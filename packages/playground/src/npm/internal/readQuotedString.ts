import { isLineTerminator } from "./isLineTerminator";
import { skipQuoted } from "./skipQuoted";

/**
 * Read one quoted literal and compute its JavaScript StringValue.
 *
 * The value is null for a malformed or unterminated literal. Its end is still
 * given, so the code behind it can be read.
 *
 * @evidence contracts/common.md#principled-implementation Escapes and line continuations contribute what ECMAScript says; a legacy octal, a short hex or an invalid code point makes the literal malformed.
 * @evidence contracts/common.md#clear-and-simple-design One pass over the literal decides value and end together.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A malformed literal gives no value rather than a guessed one.
 * @evidence contracts/common.md#meaningful-documentation The prose states what null means and why the end is given with it.
 */
export function readQuotedString(
  source: string,
  start: number,
  quote: string,
): readQuotedString.IResult {
  let value = "";
  for (let index = start + 1; index < source.length; ) {
    const character = source[index]!;
    if (character === quote) {
      return { end: index + 1, value };
    }
    if (isLineTerminator(character)) {
      return { end: index, value: null };
    }
    if (character !== "\\") {
      value += character;
      index++;
      continue;
    }

    const escaped = source[index + 1];
    if (escaped === undefined) {
      return { end: source.length, value: null };
    }
    if (isLineTerminator(escaped)) {
      index += escaped === "\r" && source[index + 2] === "\n" ? 3 : 2;
      continue;
    }

    const simple = SIMPLE_STRING_ESCAPES[escaped];
    if (simple !== undefined) {
      value += simple;
      index += 2;
      continue;
    }
    if (escaped === "0") {
      if (/[0-9]/.test(source[index + 2] ?? "")) {
        return invalidQuotedString(source, start, quote);
      }
      value += "\0";
      index += 2;
      continue;
    }
    if (escaped >= "1" && escaped <= "9") {
      return invalidQuotedString(source, start, quote);
    }
    if (escaped === "x") {
      const digits = source.slice(index + 2, index + 4);
      if (digits.length !== 2 || !/^[0-9a-fA-F]{2}$/.test(digits)) {
        return invalidQuotedString(source, start, quote);
      }
      value += String.fromCharCode(Number.parseInt(digits, 16));
      index += 4;
      continue;
    }
    if (escaped === "u") {
      if (source[index + 2] === "{") {
        const close = source.indexOf("}", index + 3);
        const digits = close < 0 ? "" : source.slice(index + 3, close);
        const significantDigits = digits.replace(/^0+/, "") || "0";
        const codePoint = Number.parseInt(digits, 16);
        if (
          close < 0 ||
          !/^[0-9a-fA-F]+$/.test(digits) ||
          significantDigits.length > 6 ||
          codePoint > 0x10ffff
        ) {
          return invalidQuotedString(source, start, quote);
        }
        value += String.fromCodePoint(codePoint);
        index = close + 1;
        continue;
      }
      const digits = source.slice(index + 2, index + 6);
      if (digits.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(digits)) {
        return invalidQuotedString(source, start, quote);
      }
      value += String.fromCharCode(Number.parseInt(digits, 16));
      index += 6;
      continue;
    }

    // IdentityEscape / NonEscapeCharacter: the slash is discarded and the
    // escaped source character contributes directly to the StringValue.
    value += escaped;
    index += 2;
  }
  return { end: source.length, value: null };
}
export namespace readQuotedString {
  /**
   * What one quoted literal says.
   *
   * @evidence contracts/common.md#principled-implementation Null separates a malformed literal from an empty string.
   * @evidence contracts/common.md#clear-and-simple-design The record holds what the lexer needs to go on.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Both members come from the literal itself.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
   */
  export interface IResult {
    /** The index behind the literal. */
    end: number;

    /** The StringValue, or null when the literal is malformed. */
    value: string | null;
  }
}

const SIMPLE_STRING_ESCAPES: Readonly<Record<string, string>> = {
  "'": "'",
  '"': '"',
  "\\": "\\",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

function invalidQuotedString(
  source: string,
  start: number,
  quote: string,
): readQuotedString.IResult {
  const end = skipQuoted(source, start, quote);
  return {
    end: end < source.length && source[end] === quote ? end + 1 : end,
    value: null,
  };
}
