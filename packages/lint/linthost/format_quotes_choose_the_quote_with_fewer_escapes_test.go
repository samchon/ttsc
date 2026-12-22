package linthost

import "testing"

// TestFormatQuotesChooseTheQuoteWithFewerEscapes verifies the quote of every
// string literal: the preferred one, unless the other needs fewer escapes.
//
//  1. Write strings with no quote, with either quote and with both inside.
//  2. Add the literals the rule must not touch: templates and JSX attributes.
//  3. Run the rule alone and require the requoted text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Each expectation is authored by hand and has the same string value as its source.
// @evidence contracts/testing.md#distinguishing-cases Both preferences occur, with a tie, a needless escape and each switch away from the preferred quote. The JSX attribute stands beside a string that does change.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatQuotesChooseTheQuoteWithFewerEscapes(t *testing.T) {
  const single = `{"prefer":"single"}`
  assertFormatRuleCases(t, "format/quotes", []formatRuleCase{
    // Double quotes are the default.
    {name: "single to double", src: "const greeting = 'hello';\n", want: "const greeting = \"hello\";\n"},
    {name: "double stays", src: "const greeting = \"hello\";\n"},
    {name: "apostrophe loses its escape", src: "const phrase = 'don\\'t';\n", want: "const phrase = \"don't\";\n"},
    {name: "double quote gains an escape", src: "const mixed = 'a\"b\\'c';\n", want: "const mixed = \"a\\\"b'c\";\n"},
    {name: "single needs no escape", src: "const greeting = 'say \"hi\"';\n"},
    {name: "double to single", src: "const s = \"\\\"\";\n", want: "const s = '\"';\n"},
    {name: "tie", src: "const s = \"\\\"'\";\n"},
    {
      name: "other escapes stay",
      src:  "const s = '\\\\\\n\\'\\u{1F600}\\\\';\nconst t = 'a\\\nb';\n",
      want: "const s = \"\\\\\\n'\\u{1F600}\\\\\";\nconst t = \"a\\\nb\";\n",
    },
    {name: "escaped backslash before a quote", src: "const s = \"\\\\\\\"\";\n", want: "const s = '\\\\\"';\n"},
    {name: "needless escape in single", options: `{"prefer":"double"}`, src: "const b = 'a\\\"b';\n"},

    {name: "prefer single", options: single, src: "const greeting = \"hello\";\n", want: "const greeting = 'hello';\n"},
    {name: "prefer single, double needs no escape", options: single, src: "const s = '\\'';\n", want: "const s = \"'\";\n"},
    {name: "prefer single keeps the escaped apostrophe", options: single, src: "const s = \"a\\\"b\\\"c'\";\n", want: "const s = 'a\"b\"c\\'';\n"},
    {name: "needless escape in double", options: single, src: "const a = \"a\\'b\";\n"},

    {name: "templates", src: "const name = `world`;\nconst greeting = `hello ${name}`;\n"},
    {
      name:    "jsx attribute",
      ext:     ".tsx",
      options: single,
      src:     "const label = \"foo\";\nconst el = <div className=\"foo\" />;\n",
      want:    "const label = 'foo';\nconst el = <div className=\"foo\" />;\n",
    },
  })
}
