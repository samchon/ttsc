// unicorn/no-empty-file: a source file with nothing but comments, `;`,
// directives such as `"use strict"` and blocks of those usually exists by
// accident: a placeholder kept around past its purpose, a generator output for
// a missing input, or a copy of a file whose body was deleted. The rule flags
// these so the file is either filled with content or removed. A file with a
// triple-slash directive has its content there.
//
// The finding stands on the first statement when one exists, and at the start
// of the file when it has none.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-empty-file.md
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoEmptyFile struct{}

func (unicornNoEmptyFile) Name() string           { return "unicorn/no-empty-file" }
func (unicornNoEmptyFile) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (unicornNoEmptyFile) Check(ctx *Context, node *shimast.Node) {
  statements := node.Statements()
  if !unicornAllEmptyStatements(statements) || unicornHasTripleSlashDirective(ctx.File.Text()) {
    return
  }
  const message = "Empty files are not allowed."
  if len(statements) == 0 {
    ctx.ReportRange(0, 0, message)
    return
  }
  ctx.Report(statements[0], message)
}

// unicornAllEmptyStatements reports whether none of the statements does
// anything.
func unicornAllEmptyStatements(statements []*shimast.Node) bool {
  return !slices.ContainsFunc(statements, func(statement *shimast.Node) bool {
    switch statement.Kind {
    case shimast.KindEmptyStatement:
      return false
    case shimast.KindBlock:
      return !unicornAllEmptyStatements(statement.Statements())
    case shimast.KindExpressionStatement:
      return statement.Expression().Kind != shimast.KindStringLiteral
    }
    return true
  })
}

// unicornHasTripleSlashDirective reports whether a line of the text is a
// `/// <…>` directive.
func unicornHasTripleSlashDirective(text string) bool {
  for line := range strings.Lines(text) {
    if directive, ok := strings.CutPrefix(strings.TrimSpace(line), "///"); ok && strings.HasPrefix(strings.TrimSpace(directive), "<") {
      return true
    }
  }
  return false
}

func init() {
  Register(unicornNoEmptyFile{})
}
