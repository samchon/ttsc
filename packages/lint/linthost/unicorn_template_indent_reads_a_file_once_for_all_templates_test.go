package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornTemplateIndentReadsAFileOnceForAllTemplates verifies
// unicorn/template-indent walks the text of a file a fixed number of times,
// however many templates it holds (#2622).
//
// Each template once looked for its line from the first byte, and each one
// without a margin detected the indentation of the whole file again.
//
//  1. Judge many templates at the margin, many indented ones, and many of one
//     line, each in a file of its own.
//  2. Count the walks over the whole text.
//  3. Compare the margin and the indentation each file gives its templates.
//
// @evidence contracts/testing.md#behavioral-verification The rule's own edit computation runs over every template of a parsed file with one shared source.
// @evidence contracts/testing.md#independent-expectations The authored margin and the four-space function body fix the text of each expected edit; a line table and one detection are all the work a file needs.
// @evidence contracts/testing.md#distinguishing-cases A margin needs only the line table, a missing one needs the detection as well, and a template of one line needs neither.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses in memory and starts no process.
func TestUnicornTemplateIndentReadsAFileOnceForAllTemplates(t *testing.T) {
  options, err := compileUnicornTemplateIndentOptions(nil)
  if err != nil {
    t.Fatal(err)
  }
  const templates = 40
  for _, row := range []struct {
    name, source, edit string
    edits, passes      int
  }{
    {"margin", "\uFEFFfunction f() {\n" + strings.Repeat("\tg`\na\n`;\n", templates) + "}\n", "\n\t\ta\n\t", templates, 1},
    {"no margin", "\uFEFF" + strings.Repeat("g`\na\n`;\n", templates) + "function f() {\n    g();\n}\n", "\n    a\n", templates, 2},
    {"one line", strings.Repeat("g`a`;\n", templates), "", 0, 0},
  } {
    file := parseTS(t, row.source)
    source := &unicornTemplateIndentSource{text: file.Text()}
    walkDescendants(file.AsNode(), func(node *shimast.Node) {
      if isUnicornTemplateIndentLiteral(node) {
        source.templates = append(source.templates, node)
      }
    })
    if len(source.templates) != templates {
      t.Fatalf("%s: %d templates, want %d", row.name, len(source.templates), templates)
    }
    changes := 0
    for _, template := range source.templates {
      edits, changed := unicornTemplateIndentEdits(source, template, options)
      if !changed {
        continue
      }
      changes++
      if len(edits) != 1 || edits[0].Text != row.edit {
        t.Fatalf("%s: edits %+v, want the text %q", row.name, edits, row.edit)
      }
    }
    if changes != row.edits || source.passes != row.passes {
      t.Errorf("%s: %d edits in %d walks over the text, want %d in %d", row.name, changes, source.passes, row.edits, row.passes)
    }
  }
}
