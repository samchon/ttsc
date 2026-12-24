import assert from "node:assert/strict";

import { parseJsonc } from "../../../../../packages/ttsc/src/compiler/internal/project/parseJsonc";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `parseJsonc` accepts and rejects the config text TypeScript-Go
 * accepts and rejects.
 *
 * The reader used to blank comments and trailing commas and hand the rest to
 * `JSON.parse`, a narrower grammar than the compiler's: a `//` comment ran past
 * a CR-only or U+2028 line end, a no-break space or a mid-file byte-order mark
 * was an error, hexadecimal, fractional-leading, and separated numbers and the
 * `\x` escape were refused, and an empty file failed although the compiler
 * reads it as an empty config. Authored lexical inputs distinguish those forms;
 * diagnostic labels beside rejection rows describe their compiler counterpart.
 * This direct parser unit asserts positioned failure, not compiler
 * diagnostics.
 *
 * 1. Parse text using each accepted lexical form.
 * 2. Parse text using each form the compiler reports.
 * 3. Assert the accepted values and a positioned failure for each rejection.
 *
 * @evidence contracts/testing.md#behavioral-verification parseJsonc is called on accepted texts (CR-only and U+2028 comments, no-break and ideographic spaces, a mid-file BOM, hex/octal/binary/fractional/separated numbers, valid escapes, raw U+2028/U+2029 string data, trailing commas, duplicate keys, empty and comment-only text), compared by deepEqual with literal values; rejected texts including legacy octal, 8/9 and malformed hexadecimal/Unicode escapes must throw a SyntaxError ending in '(line N column M)', and a CRLF case must report line 4 column 8.
 * @evidence contracts/testing.md#independent-expectations Literal expected values follow the pinned TypeScript-Go scanner and JSON-value grammar; no product parse supplies an expected value. scanString permits raw U+2028/U+2029 data but reports invalid escape diagnostics, propagated through parser scanError and config parsing diagnostics. Diagnostic labels appear only in assertion messages: rejection assertions check a positioned SyntaxError and do not certify the corresponding compiler code.
 * @evidence contracts/testing.md#distinguishing-cases Accepted rows contrast with rejected rows by lexical form: line terminators in comments and raw Unicode separators inside strings, Unicode whitespace, number radices/separators/fractions, valid escapes, trailing commas, duplicate and __proto__ keys versus single-quoted strings, bare identifiers, signs, legacy octal numbers and escapes, 8/9 escapes, malformed x/u escapes, bad separators, missing commas, trailing text, and a comment, string, escape, object, array or value that the text ends in; each white space character beside the neighbours of its ranges; every line end counts once in a position, and CRLF as one.
 * @evidence contracts/testing.md#execution-ownership A unit test calling parseJsonc directly with strings; no files, compiler process or ttsc host.
 */
export function test_parsejsonc_reads_the_config_grammar_typescript_go_reads(): void {
  const B = "\\";
  const accepted: [string, unknown][] = [
    ['{\r// cr comment\r"a": 1\r}', { a: 1 }],
    ['{ // ls comment "a": 1}', { a: 1 }],
    ['{ "a": 1}', { a: 1 }],
    ['{ "a":　 1}', { a: 1 }],
    [' ﻿{"a": 1}', { a: 1 }],
    ['{"a": 0x1F, "b": 0o7, "c": 0B11}', { a: 31, b: 7, c: 3 }],
    [
      '{"a": .5, "b": 5., "c": 1e2, "d": 1_000, "e": 0x1_0}',
      { a: 0.5, b: 5, c: 100, d: 1000, e: 16 },
    ],
    ['{"a": - 1, "b": -0x2}', { a: -1, b: -2 }],
    [`{"a": "${B}x61${B}u0062${B}u{63}${B}0"}`, { a: "abc\0" }],
    [`{"a": "x${B}\ny", "b": "${B}q"}`, { a: "xy", b: "q" }],
    ['{"a": "x\u2028y", "b": "x\u2029y"}', { a: "x\u2028y", b: "x\u2029y" }],
    [
      `{"a": "${B}x4A${B}x6b${B}u004C${B}u{6d}${B}u{10FFFF}"}`,
      { a: "JkLm\u{10FFFF}" },
    ],
    ['{"a": [1, 2,], "b": {"c": null,},}', { a: [1, 2], b: { c: null } }],
    ['{"a": 1, "a": 2}', { a: 2 }],
    ["", {}],
    ["// only a comment\n", {}],
    [
      '{// ps comment\u2029"a": true, /* // */ "b": false}',
      { a: true, b: false },
    ],
    [
      `{"a": "${B}b${B}f${B}n${B}r${B}t${B}v${B}"${B}'${B}${B}"}`,
      { a: "\b\f\n\r\t\v\"'\\" },
    ],
    ...["\r\n", "\r", "\u2028", "\u2029"].map((end): [string, unknown] => [
      `{"a": "x${B}${end}y"}`,
      { a: "xy" },
    ]),
    [
      '{"a": 2E+1, "b": 25e-1, "c": .5e1, "d": 0X1f, "e": 0O17, "f": 0b1_0}',
      { a: 20, b: 2.5, c: 5, d: 31, e: 15, f: 2 },
    ],
    ...WHITE_SPACE.map((code): [string, unknown] => [
      `${String.fromCharCode(code)}{"a": 1}`,
      { a: 1 },
    ]),
  ];
  const ledger = new TestFailureLedger();
  for (const [text, expected] of accepted)
    ledger.row(JSON.stringify(text), () =>
      assert.deepEqual(parseJsonc(text), expected),
    );
  ledger.row("a __proto__ key stays an ordinary key", () =>
    assert.deepEqual(
      Object.keys(parseJsonc('{"__proto__": {"x": 1}}') as object),
      ["__proto__"],
    ),
  );

  const rejected: [string, string][] = [
    ["{'a': 1}", "TS1327"],
    ["{a: 1}", "TS1327"],
    ["{\"a\": 'x'}", "TS1327"],
    ['{"a": +1}', "TS1328"],
    ['{"a": Infinity}', "TS1328"],
    ['{"a": [1,,]}', "TS1328"],
    ['{"a": 010}', "TS1121"],
    ['{"a": 08}', "TS1489"],
    ['{"a": 1__0}', "TS6189"],
    ['{"a": 1_}', "TS6188"],
    ['{"a": 1.2.3}', "TS1005"],
    ['{"a": 1 "b": 2}', "TS1005"],
    ['{,"a": 1}', "TS1136"],
    ['{"a": 1} x', "TS1012"],
    ["{/* open", "TS1010"],
    ['{"a": "x\ny"}', "unterminated string"],
    [`{"a": "${B}101"}`, "legacy octal escape"],
    [`{"a": "${B}01"}`, "legacy octal escape"],
    [`{"a": "${B}8"}`, "invalid 8 escape"],
    [`{"a": "${B}9"}`, "invalid 9 escape"],
    [`{"a": "${B}xZ1"}`, "hexadecimal digit expected"],
    [`{"a": "${B}x1"}`, "hexadecimal digit expected"],
    [`{"a": "${B}u12Z4"}`, "hexadecimal digit expected"],
    [`{"a": "${B}u123"}`, "hexadecimal digit expected"],
    [`{"a": "${B}u{}"}`, "hexadecimal digit expected"],
    [`{"a": "${B}u{61"}`, "unterminated Unicode escape"],
    [`{"a": "${B}u{110000}"}`, "Unicode escape out of range"],
    [`{"a": "${B}`, "text ends in an escape"],
    ['{"a": -"x"}', "a sign takes a number"],
    ['{"a": 1e}', "TS1124"],
    ['{"a" 1}', "TS1005"],
    ["{", "TS1005"],
    ['{"a": 1', "TS1005"],
    ['{"a": [1', "TS1005"],
    ['{"a":', "TS1109"],
    // The neighbours of the white space ranges are not white space.
    ...[0x84, 0x180e, 0x1fff, 0x200c, 0x2060].map((code): [string, string] => [
      `${String.fromCharCode(code)}{"a": 1}`,
      "TS1328",
    ]),
  ];
  for (const [text, diagnostic] of rejected)
    ledger.row(`${JSON.stringify(text)} (${diagnostic})`, () =>
      assert.throws(
        () => parseJsonc(text),
        (error: unknown) =>
          error instanceof SyntaxError &&
          /\(line \d+ column \d+\)$/.test(error.message),
      ),
    );
  ledger.throwIfFailed("parseJsonc read a text unlike the compiler");
  assert.throws(
    () => parseJsonc('{\r\n// crlf\r\n\r\n  "a": ]'),
    /line 4 column 8/,
    "a CRLF pair counts as one line end",
  );
  assert.throws(
    () => parseJsonc("\r\u2028\u2029\n x"),
    /line 5 column 2/,
    "each other line end counts alone",
  );
}

/** Each character that TypeScript-Go's scanner skips within a line. */
const WHITE_SPACE: readonly number[] = [
  0x09, 0x0b, 0x0c, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
  0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x200b, 0x202f,
  0x205f, 0x3000, 0xfeff,
];
