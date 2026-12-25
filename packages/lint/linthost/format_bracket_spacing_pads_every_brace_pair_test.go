package linthost

import (
  "strings"
  "testing"
)

// TestFormatBracketSpacingPadsEveryBracePair verifies the space inside the
// braces of objects, patterns, imports, attributes and types.
//
// A pair that holds something takes one space on each side, or none under
// `spacing: false`. An empty pair takes none, unless it spans lines. Every
// ECMAScript space counts as space, a line break never does.
//
//  1. Write each kind of pair with the space it must not have.
//  2. Write empty pairs around every ECMAScript space and line separator.
//  3. Run the rule alone and require the settled text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand, and the space characters are listed from ECMAScript's WhiteSpace and LineTerminator productions.
// @evidence contracts/testing.md#distinguishing-cases Both spacings occur. Spaces inside a string stay beside the ones that go, and three characters that only resemble a space are kept.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatBracketSpacingPadsEveryBracePair(t *testing.T) {
  const on, off = `{"spacing":true}`, `{"spacing":false}`
  cases := []formatRuleCase{
    {name: "object", options: on, src: "const a = {x: 1};\n", want: "const a = { x: 1 };\n"},
    {name: "object with other spaces", options: on, src: "const a = {\u00a0x: \"\u00a0\"\u00a0};\n", want: "const a = { x: \"\u00a0\" };\n"},
    {name: "pattern", options: on, src: "const {x, y} = obj;\n", want: "const { x, y } = obj;\n"},
    {name: "named imports", options: on, src: "import {foo, bar} from \"m\";\n", want: "import { foo, bar } from \"m\";\n"},
    {name: "named exports", options: on, src: "export {foo, bar};\n", want: "export { foo, bar };\n"},
    {name: "padded by default", src: "const a = {x: 1};\n", want: "const a = { x: 1 };\n"},
    {name: "other braces", options: on, src: "class A {b = 1}\ninterface C {d: 1}\nenum E {F}\nfunction g() {return 1}\n"},
    {
      name:    "import attributes",
      options: on,
      src:     "import data from \"data\" with {type: \"json\"};\n",
      want:    "import data from \"data\" with { type: \"json\" };\n",
    },
    {
      name:    "import attributes behind a commented brace",
      options: off,
      src:     "import data from \"data\" with /* { a } */ { type: \"json\" };\n",
      want:    "import data from \"data\" with /* { a } */ {type: \"json\"};\n",
    },
    {name: "mapped type", options: on, src: "type M<T> = {[K in keyof T]: T[K]};\n", want: "type M<T> = { [K in keyof T]: T[K] };\n"},
    {
      name:    "type literal",
      options: on,
      src:     "export type J = {alpha:number;bravo:string};\n",
      want:    "export type J = { alpha:number;bravo:string };\n",
    },
    // The edits are applied once, and ttsc gives up after ten passes (#2955).
    {
      name:    "twelve nested objects",
      options: on,
      src:     "const a = " + strings.Repeat("{a: ", 12) + "1" + strings.Repeat("}", 12) + ";\n",
      want:    "const a = " + strings.Repeat("{ a: ", 12) + "1" + strings.Repeat(" }", 12) + ";\n",
    },
    {name: "one side", options: on, src: "const a = { x: {y: 1 }};\n", want: "const a = { x: { y: 1 } };\n"},
    {name: "comment", options: on, src: "const b = {/*keep*/};\n", want: "const b = { /*keep*/ };\n"},
    {name: "padded object", options: on, src: "const a = { x: 1 };\n"},
    {name: "padded type literal", options: on, src: "export type J = { alpha: number; bravo: string };\n"},

    {name: "object without spacing", options: off, src: "const a = { x: 1 };\n", want: "const a = {x: 1};\n"},
    {name: "object with other spaces without spacing", options: off, src: "const a = { \u00a0x: \"\u00a0\"\u00a0 };\n", want: "const a = {x: \"\u00a0\"};\n"},
    {name: "comment without spacing", options: off, src: "const b = { /*keep*/ };\n", want: "const b = {/*keep*/};\n"},
  }
  for mode, options := range map[string]string{"on": on, "off": off} {
    cases = append(cases, formatRuleCase{name: "empty " + mode, options: options, src: "const b = {};\n"})
    for name, space := range map[string]string{
      "spaces": "   ", "tab": "\t", "mixed": " \t ",
      "nbsp": "\u00a0", "byte order mark": "\ufeff", "vertical tab": "\v", "form feed": "\f",
      "ogham": "\u1680", "en quad": "\u2000", "em quad": "\u2001", "en space": "\u2002",
      "em space": "\u2003", "three per em": "\u2004", "four per em": "\u2005", "six per em": "\u2006",
      "figure space": "\u2007", "punctuation space": "\u2008", "thin space": "\u2009",
      "hair space": "\u200a", "narrow nbsp": "\u202f", "mathematical space": "\u205f",
      "ideographic space": "\u3000",
    } {
      cases = append(cases, formatRuleCase{
        name: name + " " + mode, options: options, src: "const b = {" + space + "};\n", want: "const b = {};\n",
      })
    }
    for name, line := range map[string]string{
      "line feed": "\n", "carriage return and line feed": "\r\n",
      "line separator": "\u2028", "paragraph separator": "\u2029",
      "padded line separator": " \u2028 ", "padded paragraph separator": " \u2029 ",
    } {
      cases = append(cases, formatRuleCase{name: name + " " + mode, options: options, src: "const b = {" + line + "};\n"})
    }
  }
  assertFormatRuleCases(t, "format/bracket-spacing", cases)
  for _, other := range []string{"\u0085", "\u200b", "\u180e"} {
    if got := trimBracketSpacingWhitespace(" " + other + "payload" + other + " "); got != other+"payload"+other {
      t.Errorf("%q is no ECMAScript space: got %q", other, got)
    }
  }
}
