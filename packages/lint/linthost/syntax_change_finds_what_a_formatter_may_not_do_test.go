package linthost

import "testing"

// TestSyntaxChangeFindsWhatAFormatterMayNotDo verifies the comparison that keeps
// a damaged text from being written, because a comparison that accepts too much
// loses source code and one that accepts too little leaves files unformatted.
//
//  1. Pair a source with a text that a formatter may give it, and one it may not.
//  2. Compare the pair without a rule that owns more than the layout.
//  3. Repeat the reordered, merged and renamed ones with the rule that owns that.
//     A tag that moved still counts.
//
// @evidence contracts/testing.md#behavioral-verification The comparison that the format command applies to each changed file reads two parsed texts.
// @evidence contracts/testing.md#independent-expectations Every pair is authored by hand, and the grammar decides whether both texts say the same.
// @evidence contracts/testing.md#distinguishing-cases Each kind of loss stands beside a change of layout, and a sorted text passes only for the rule that sorts.
// @evidence contracts/testing.md#execution-ownership Each pair costs two parses in this process.
func TestSyntaxChangeFindsWhatAFormatterMayNotDo(t *testing.T) {
  runBesideOthers(t)
  const sorts, tags = "format/sort-imports", "format/jsdoc"
  for _, row := range []struct {
    name, before, after, rule string
    same                      bool
  }{
    {name: "layout", before: "a( b,c );", after: "a(\n  b,\n  c,\n)\n", same: true},
    {name: "quotes", before: "a = { 'b': 'it\\'s' }", after: "a = { b: \"it's\" };\n", same: true},
    {name: "comment indentation", before: "/*\n   * a\n   */\nb", after: "/*\n * a\n */\nb;\n", same: true},
    {name: "comment", before: "a /* b */", after: "a;\n"},
    {name: "comment text", before: "// a\nb", after: "// c\nb"},
    {name: "modifier", before: "export import a, { b } from 'c'", after: "import a, { b } from 'c'"},
    {name: "string", before: "a = 'b'", after: "a = 'c'"},
    {name: "line end in an attribute", before: "<a b=\"c\nd\" />", after: "<a b=\"c\r\nd\" />;\n", same: true},
    {name: "line end in a string", before: "a = 'c\\nd'", after: "a = 'c\\r\\nd'"},
    {name: "template", before: "a = `b  c`", after: "a = `b c`"},
    {name: "statement that became a body", before: "global;\n{ a }", after: "global\n{ a }"},
    {name: "grouping", before: "a = (b + c) * d", after: "a = b + c * d"},
    {name: "order", before: "import { b, a } from 'c'", after: "import { a, b } from 'c'"},
    {name: "sorted", before: "import { b, a } from 'c'", after: "import { a, b } from 'c'", rule: sorts, same: true},
    {
      name:   "merged",
      before: "import type { a } from 'c'\nimport type { b } from 'c'", after: "import type { a, b } from 'c'",
      rule: sorts, same: true,
    },
    {
      name:   "merged into an equal statement",
      before: "import { a } from 'c'\nimport { a } from 'c'\nb", after: "import { a } from 'c'\nb", rule: sorts, same: true,
    },
    {name: "comment between equal statements", before: "a;\n// b\nc;", after: "a;\nc;"},
    {name: "comment after equal statements", before: "a;\n// b\n", after: "a;\n"},
    {name: "statement among equal ones", before: "a;\na;\nb;", after: "a;\nb;"},
    {name: "lost while sorting", before: "import { b, a } from 'c'", after: "import { a } from 'c'", rule: sorts},
    {name: "tag", before: "/** @return a */\nb", after: "/** @returns a */\nb"},
    {name: "renamed tag", before: "/** @return a */\nb", after: "/** @returns a */\nb", rule: tags, same: true},
    {name: "lost beside a tag", before: "/** @return a */\nb", after: "/** @returns */\nb", rule: tags},
    {name: "moved tag", before: "/**\n * @return a\n * @arg b\n */\nc", after: "/**\n * @param b\n * @returns a\n */\nc", rule: tags},
  } {
    change := syntaxChange(parseSourceText(t, "/a.tsx", row.before), parseSourceText(t, "/a.tsx", row.after), map[string]struct{}{row.rule: {}})
    if (change == "") != row.same {
      t.Errorf("%s: %q", row.name, change)
    }
  }
}
