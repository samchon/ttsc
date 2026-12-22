package linthost

import "testing"

// TestFormatArrowParensFollowsThePreference verifies which arrow parameters
// gain or lose their parentheses under "always" and "avoid".
//
// Only one plain name can stand without parentheses. A type, default, pattern,
// type parameter or return type needs them, and a comment beside the name would
// lose its place, so the rule leaves all of these.
//
//  1. Write one arrow per parameter shape, with and without a trailing comma.
//  2. Run the rule alone under the preference the case names.
//  3. Require the parentheses changed, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from the arrow function grammar.
// @evidence contracts/testing.md#distinguishing-cases The same parameters stand under both preferences with opposite results, beside every shape that needs its parentheses. A comment behind the arrow's own parameter blocks the change and one elsewhere in the list does not.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatArrowParensFollowsThePreference(t *testing.T) {
  const always, avoid = `{"prefer":"always"}`, `{"prefer":"avoid"}`
  assertFormatRuleCases(t, "format/arrow-parens", []formatRuleCase{
    {name: "always bare", options: always, src: "const a = x => x;\n", want: "const a = (x) => x;\n"},
    {name: "always wrapped", options: always, src: "const a = (x) => x;\n"},
    {name: "always with a comma", options: always, src: "const a = (x,) => x;\n"},
    {name: "always async with a comma", options: always, src: "const a = async (x,) => x;\n"},
    {name: "always over lines", options: always, src: "const a = (\n  x,\n) => x;\n"},
    {name: "always between other spaces", options: always, src: "const a = (\u00a0x\ufeff) => x;\n"},
    {name: "always as an argument", options: always, src: "f(x => x);\n", want: "f((x) => x);\n"},
    {name: "avoid between other spaces", options: avoid, src: "const a = (\u00a0x\ufeff) => x;\n", want: "const a = x => x;\n"},
    {name: "avoid comment behind another space", options: avoid, src: "const a = (x\u00a0/* c */) => x;\n"},
    {name: "avoid as an argument", options: avoid, src: "f(x => x);\n"},
    {name: "always comment before the name", options: always, src: "const a = (/* c */ x) => x;\n"},
    {name: "always comment behind the name", options: always, src: "const a = (x /* c */) => x;\n"},
    {name: "always comment before the comma", options: always, src: "const a = (x /* c */,) => x;\n"},
    {name: "always comment behind the comma", options: always, src: "const a = (x, /* c */) => x;\n"},

    {name: "avoid wrapped", options: avoid, src: "const a = (x) => x;\n", want: "const a = x => x;\n"},
    {name: "avoid async", options: avoid, src: "const i = async (x) => x;\n", want: "const i = async x => x;\n"},
    {
      name: "avoid behind a touching keyword", options: avoid,
      src:  "const i = async(x) => x;\nfunction f() {\n  return(x) => x;\n}\nfunction* g() {\n  yield(x) => x;\n}\nexport default(x) => x;\n",
      want: "const i = async x => x;\nfunction f() {\n  return x => x;\n}\nfunction* g() {\n  yield x => x;\n}\nexport default x => x;\n",
    },
    {name: "avoid with a comma", options: avoid, src: "const a = (x,) => x;\n", want: "const a = x => x;\n"},
    {name: "avoid async with a comma", options: avoid, src: "const a = async (x,) => x;\n", want: "const a = async x => x;\n"},
    {name: "avoid over lines", options: avoid, src: "const a = (\n  x,\n) => x;\n", want: "const a = x => x;\n"},
    {name: "avoid comment behind the arrow", options: avoid, src: "const a = [(x) => x, /* c */ 1];\n", want: "const a = [x => x, /* c */ 1];\n"},

    {name: "avoid other lists", options: avoid, src: "const a = [(...x) => x, (x?) => x, (x, y) => x, () => 1, (x = 1) => x];\n"},
    {name: "always by default", src: "const a = x => x;\n", want: "const a = (x) => x;\n"},
    {name: "avoid type", options: avoid, src: "const c = (x: number) => x;\n"},
    {name: "avoid type with a comma", options: avoid, src: "const a = (x: number,) => x;\n"},
    {name: "avoid default with a comma", options: avoid, src: "const a = (x = 1,) => x;\n"},
    {name: "avoid pattern", options: avoid, src: "const d = ({ x }) => x;\n"},
    {name: "avoid pattern with a comma", options: avoid, src: "const a = ({ x },) => x;\n"},
    {name: "avoid return type", options: avoid, src: "const f = (x): number => x;\n"},
    {name: "avoid type parameter", options: avoid, src: "const f = <T>(x) => x;\n"},
    {name: "avoid type parameter with a comma", options: avoid, src: "const a = <T>(x,) => x;\n"},
    {name: "avoid typed by a type parameter", options: avoid, src: "const a = <T>(x: T,) => x;\n"},
    {name: "avoid comment behind the name", options: avoid, src: "const a = (x /* c */) => x;\n"},
    {name: "avoid comment before the arrow", options: avoid, src: "const a = (x) /* c */ => x;\n"},
    {name: "avoid comment before the comma", options: avoid, src: "const a = (x /* c */,) => x;\n"},
    {name: "avoid comment behind the comma", options: avoid, src: "const a = (x, /* c */) => x;\n"},
  })

  // A parenthesis that opens a statement must not call the one above.
  assertFormatCases(t, map[string]any{"semi": false}, []formatCase{
    {
      name: "statements lose their semicolons",
      src:  "a;\nx => x;\nfunction f() {\n  b;\n  c ?? d ? e : f;\n}\n",
      want: "a\n;(x) => x\nfunction f() {\n  b\n  ;(c ?? d) ? e : f\n}\n",
    },
    {name: "statement behind an empty one", src: "function f() {}\n;\nx => x\n", want: "function f() {}\n;(x) => x\n"},
  })
  assertFormatCases(t, map[string]any{}, []formatCase{
    {
      name: "statements gain their semicolons",
      src:  "a\nx => x\nfunction f() {\n  b\n  c ?? d ? e : f\n}\nx => x\n",
      want: "a;\n(x) => x;\nfunction f() {\n  b;\n  (c ?? d) ? e : f;\n}\n(x) => x;\n",
    },
  })

  // What a comment declares in a JavaScript file is no part of the arrow's text.
  assertFormatCases(t, map[string]any{"arrowParens": "avoid"}, []formatCase{
    {
      name: "optional by a comment", ext: ".js",
      src:  "/** @param {string} [x] */\nconst a = (x) => x;\n",
      want: "/** @param {string} [x] */\nconst a = x => x;\n",
    },
    {
      name: "generic by a comment", ext: ".js",
      src:  "/**\n * @template T\n * @param {T} x\n */\nconst a = (x) => x;\n",
      want: "/**\n * @template T\n * @param {T} x\n */\nconst a = x => x;\n",
    },
  })
}
