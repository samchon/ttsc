package compiler

import (
  "strings"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  innerprinter "github.com/microsoft/TypeScript/tsc/internal/printer"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// mapPlace is the project of a printed file.
type mapPlace struct{}

func (mapPlace) CommonSourceDirectory() tspath.RootedDirectoryPath { return "/project" }
func (mapPlace) BaseDirectory() tspath.RootedDirectoryPath         { return "/project" }
func (mapPlace) CaseSensitivity() tspath.CaseSensitivity           { return tspath.CaseSensitive }

// TestPrintedMapTrailerStartsALine verifies the source map trailer stands on
// its own line, whether or not the printed code ended one.
//
// A runtime reads the trailer from a line comment. Behind code on the same line
// it would still be a comment, and the recorded offset would cut into the code.
//
//  1. Print a whole file, which ends its last line itself.
//  2. Print one expression, which ends none, with each kind of line break.
//  3. Require the exact text and the offset at which the trailer starts.
//
// @evidence contracts/testing.md#behavioral-verification Prints parsed nodes through the public function and reads the script text and the offset.
// @evidence contracts/testing.md#independent-expectations Each printed text is written in the table.
// @evidence contracts/testing.md#distinguishing-cases Only the two expressions need the break, and only one of them a carriage return.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses one string in memory.
func TestPrintedMapTrailerStartsALine(t *testing.T) {
  file := parser.ParseSourceFile(innerast.SourceFileParseOptions{FileName: "/project/main.ts", PathKey: "/project/main.ts"}, "value;", innercore.ScriptKindTS)
  expression := file.Statements.Nodes[0].Expression()
  for _, row := range []struct {
    name    string
    node    *innerast.Node
    newLine innercore.NewLineKind
    want    string
  }{
    {"a file", file.AsNode(), innercore.NewLineKindLF, "value;\n//# sourceMappingURL=main.js.map"},
    {"an expression", expression, innercore.NewLineKindLF, "value\n//# sourceMappingURL=main.js.map"},
    {"an expression with CRLF", expression, innercore.NewLineKindCRLF, "value\r\n//# sourceMappingURL=main.js.map"},
  } {
    options := &innercore.CompilerOptions{SourceMap: innercore.TSTrue, NewLine: row.newLine}
    printed := PrintFileWithSourceMap(innerprinter.NewEmitContext(), row.node, file, options, mapPlace{}, "/project/main.js", "/project/main.js.map")
    if printed.JS != row.want || printed.SourceMapUrlPos != strings.Index(row.want, "//#") {
      t.Errorf("%s: %q with its trailer at %d, want %q", row.name, printed.JS, printed.SourceMapUrlPos, row.want)
    }
  }
}
