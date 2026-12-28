package linthost

import (
  "strings"
  "testing"
)

// TestFormatRulesSeeEveryLineTerminator verifies that the rules which join or
// split lines take every line terminator of the language for the end of a line.
//
// ECMAScript also ends a line at a carriage return alone, at U+2028 and at
// U+2029. Four rules looked for a line feed only: they split statements that
// stood on lines of their own, joined bodies of several lines, and copied types
// of several lines as if they had one (samchon/ttsc#3929).
//
//  1. Write each layout with each of the three terminators in the place that the
//     rule reads.
//  2. Require the authored text, or no finding where the layout is settled or
//     where the rule leaves elements of several lines alone.
//
// @evidence contracts/testing.md#behavioral-verification Each registered rule runs over a parsed file, and its edits are applied and checked again.
// @evidence contracts/testing.md#independent-expectations The texts are authored from the same layouts written with line feeds, whose results the units of each rule hold.
// @evidence contracts/testing.md#distinguishing-cases Every rule has a layout it changes or keeps only when it sees the terminator. A template and a plain comment keep their inner lines where code and an aligned comment move.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. TestFormatClauseJoin and the units of the other rules own the layouts with line feeds.
func TestFormatRulesSeeEveryLineTerminator(t *testing.T) {
  const narrow = `{"printWidth":50}`
  for rule, rows := range map[string][]formatRuleCase{
    "format/clause-join": {
      {name: "body on the next line", src: "if (a)$  b();\n", want: "if (a) b();\n"},
      {name: "body of several lines", src: "if (a)\n  run($    b$  );\n"},
      {name: "head of several lines", src: "if ($  a$)\n  b();\n"},
      {
        name: "labeled body",
        src:  "{\n  outer:\n    for (;;) {$      run();$    }\n}\n",
        want: "{\n  outer: for (;;) {$    run();$  }\n}\n",
      },
      {name: "template in a labeled body", src: "outer:\n  run(`a$    b`);\n", want: "outer: run(`a$    b`);\n"},
      {name: "comment in a labeled body", src: "outer:\n  run(/* a$    b */);\n", want: "outer: run(/* a$    b */);\n"},
      {
        name: "aligned comment in a labeled body",
        src:  "outer:\n  run(/*$   * a$   */);\n",
        want: "outer: run(/*$ * a$ */);\n",
      },
    },
    "format/statement-split": {
      {name: "statements on two lines", src: "a();$b();\n"},
      {name: "semicolon that guards its line", src: "// guard$;(bar as Baz).qux()\n"},
      {name: "two statements before a line of its own", src: "a(); b();$c();\n", want: "a();\nb();$c();\n"},
    },
    "format/declaration-header": {
      {
        name:    "name on the next line",
        options: narrow,
        src:     "class$  Foo extends Base implements First, Second, Third, Fourth {\n  a = 1;\n}\n",
      },
      {
        name:    "parent of several lines",
        options: narrow,
        src:     "interface A extends First<{$  a: number;$}>, SecondParentName, ThirdParentName, Fourth {}\n",
      },
      {
        name:    "empty body of two lines",
        options: narrow,
        src:     "class Foo extends Base implements First, Second, Third {$}\n",
        want:    "class Foo\n  extends Base\n  implements First, Second, Third {$}\n",
      },
    },
    "format/parameter-properties": {
      {name: "one parameter per line", src: "class A {\n  constructor($    private a: string,$    private b: string,$  ) {}\n}\n"},
      {name: "parameter of several lines", src: "class A {\n  constructor(private a: {$    b: string;$  }, private c: string) {}\n}\n"},
    },
  } {
    var cases []formatRuleCase
    for _, end := range []struct{ name, text string }{
      {"carriage return", "\r"},
      {"line separator", "\u2028"},
      {"paragraph separator", "\u2029"},
    } {
      for _, row := range rows {
        row.name += " with a " + end.name
        row.src = strings.ReplaceAll(row.src, "$", end.text)
        row.want = strings.ReplaceAll(row.want, "$", end.text)
        cases = append(cases, row)
      }
    }
    assertFormatRuleCases(t, rule, cases)
  }
}
