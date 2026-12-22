package linthost

import "testing"

// TestFormatQuotePropsFollowTheMode verifies which property names keep, lose or
// gain their quotes under each mode.
//
// "as-needed" drops the quotes of every name that is an identifier.
// "consistent" quotes all names of an object when one needs it. "preserve"
// changes nothing. `__proto__` is an ordinary name in both spellings, but a
// computed one is another property and stays.
//
//  1. Write objects, classes, interfaces and type literals with quoted, plain,
//     reserved, numeric and escaped names.
//  2. Run the rule alone under the mode the case names.
//  3. Require the names requoted, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand; every name denotes the same property before and after.
// @evidence contracts/testing.md#distinguishing-cases Class fields keep quotes that methods lose, a name that is no identifier decides its object under "consistent" only, and escaped names are written as they read.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatQuotePropsFollowTheMode(t *testing.T) {
  const asNeeded, consistent = `{"mode":"as-needed"}`, `{"mode":"consistent"}`
  cases := []formatRuleCase{
    {name: "as-needed object", options: asNeeded, src: "const a = { \"foo\": 1, \"bar\": 2 };\n", want: "const a = { foo: 1, bar: 2 };\n"},
    {name: "as-needed reserved word", options: asNeeded, src: "const f = { \"default\": 1 };\n", want: "const f = { default: 1 };\n"},
    {name: "as-needed interface", options: asNeeded, src: "interface Shape { \"width\": number }\n", want: "interface Shape { width: number }\n"},
    {name: "as-needed type literal", options: asNeeded, src: "type Shape = { \"height\": number };\n", want: "type Shape = { height: number };\n"},
    {name: "as-needed method", options: asNeeded, src: "class C { \"run\"() {} }\n", want: "class C { run() {} }\n"},
    {name: "as-needed by default", src: "const a = { \"foo\": 1 };\n", want: "const a = { foo: 1 };\n"},
    {
      name:    "as-needed class expression",
      options: asNeeded,
      src:     "const C = class { \"run\"() {} set \"it\"(v) {} };\n",
      want:    "const C = class { run() {} set it(v) {} };\n",
    },
    {name: "as-needed field", options: asNeeded, src: "class C { \"field\" = 1; \"run\"() {} }\n", want: "class C { \"field\" = 1; run() {} }\n"},
    {name: "as-needed proto field", options: asNeeded, src: "class C { \"__proto__\" = 1; \"run\"() {} }\n", want: "class C { \"__proto__\" = 1; run() {} }\n"},
    {name: "as-needed name with a dash", options: asNeeded, src: "const b = { foo: 1, \"bar-baz\": 2 };\n"},
    {
      name:    "as-needed name of a construct signature",
      options: asNeeded,
      src:     "interface A { \"new\"(): void; \"a\": 1 }\ntype B = { \"new\"<T>(): T; \"new\": 1 };\nclass C { \"new\"() {} }\n",
      want:    "interface A { \"new\"(): void; a: 1 }\ntype B = { \"new\"<T>(): T; new: 1 };\nclass C { new() {} }\n",
    },
    {
      name:    "as-needed name of a modifier",
      options: asNeeded,
      src:     "interface A {\n  \"get\"\n  a: 1\n  \"set\"\n  b: 1\n  \"static\"\n  c: 1\n  \"export\"\n  d: 1\n  \"get\": 1\n  \"set\"?: 1\n  \"static\"(): 1\n}\n",
      want:    "interface A {\n  \"get\"\n  a: 1\n  \"set\"\n  b: 1\n  \"static\"\n  c: 1\n  \"export\"\n  d: 1\n  get: 1\n  set?: 1\n  static(): 1\n}\n",
    },
    {
      name:    "as-needed name of a modifier before punctuation",
      options: asNeeded,
      src:     "interface A { \"get\"; \"set\", \"static\"<T>(): 1; }\ntype B = { \"export\" };\n",
      want:    "interface A { get; set, static<T>(): 1; }\ntype B = { export };\n",
    },
    {
      name:    "as-needed behind a touching modifier",
      options: asNeeded,
      src:     "class C { static\"a\"() {} get\"b\"() { return 1 } }\nconst d = { async\"e\"() {}, *\"f\"() {} };\ninterface G { get\"h\"(): 1 }\n",
      want:    "class C { static a() {} get b() { return 1 } }\nconst d = { async e() {}, *f() {} };\ninterface G { get h(): 1 }\n",
    },
    {
      name:    "as-needed name of an operator behind a field",
      options: asNeeded,
      src:     "class C {\n  a = 1\n  \"in\"() {}\n  b = 1\n  \"instanceof\"() {}\n  c = 1;\n  \"in\"() {}\n  \"in\"() {}\n  d = 1\n  static \"in\"() {}\n  e = 1\n  \"run\"() {}\n}\n",
      want:    "class C {\n  a = 1\n  \"in\"() {}\n  b = 1\n  \"instanceof\"() {}\n  c = 1;\n  in() {}\n  in() {}\n  d = 1\n  static in() {}\n  e = 1\n  run() {}\n}\n",
    },
    {name: "as-needed number", options: asNeeded, src: "const e = { \"123\": 1 };\n"},

    {name: "consistent identifiers", options: consistent, src: "const a = { \"a\": 1, \"b\": 2 };\n", want: "const a = { a: 1, b: 2 };\n"},
    {name: "consistent name with a dash", options: consistent, src: "const value = { foo: 1, \"bar-baz\": 2 };\n", want: "const value = { \"foo\": 1, \"bar-baz\": 2 };\n"},
    {name: "consistent escape", options: consistent, src: "const value = { f\\u006fo: 1, \"bar-baz\": 2 };\n", want: "const value = { \"foo\": 1, \"bar-baz\": 2 };\n"},
    {name: "consistent braced escape", options: consistent, src: "const value = { \\u{66}oo: 1, \"bar-baz\": 2 };\n", want: "const value = { \"foo\": 1, \"bar-baz\": 2 };\n"},
    {name: "consistent unicode", options: consistent, src: "const value = { α: 1, \"bar-baz\": 2 };\n", want: "const value = { \"α\": 1, \"bar-baz\": 2 };\n"},
    {name: "consistent members of types and classes", options: consistent, src: "type T = { foo: 1; \"bar-baz\": 2 };\ninterface I { foo: 1; \"bar-baz\": 2 }\nclass C { foo() {} \"bar-baz\"() {} }\n"},

    {name: "preserve", options: `{"mode":"preserve"}`, src: "const a = { \"foo\": 1 };\n"},
  }
  for mode, options := range map[string]string{"as-needed": asNeeded, "consistent": consistent} {
    cases = append(cases,
      formatRuleCase{name: mode + " proto", options: options, src: "const c = { \"__proto__\": 1, \"foo\": 2 };\n", want: "const c = { __proto__: 1, foo: 2 };\n"},
      formatRuleCase{
        name:    mode + " computed proto",
        options: options,
        src:     "const obj = { \"__proto__\": null, [\"__proto__\"]: null, \"foo\": 2 };\n",
        want:    "const obj = { __proto__: null, [\"__proto__\"]: null, foo: 2 };\n",
      },
      formatRuleCase{name: mode + " proto method", options: options, src: "class C { \"__proto__\"() {} }\n", want: "class C { __proto__() {} }\n"},
      formatRuleCase{name: mode + " proto in an interface", options: options, src: "interface Shape { \"__proto__\": number }\n", want: "interface Shape { __proto__: number }\n"},
      formatRuleCase{name: mode + " proto in a type literal", options: options, src: "type Shape = { \"__proto__\": number };\n", want: "type Shape = { __proto__: number };\n"},
    )
  }
  assertFormatRuleCases(t, "format/quote-props", cases)
}
