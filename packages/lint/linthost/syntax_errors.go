package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// touchesSyntaxError reports whether the parser found an error in the text of
// node or at one of its ends. It may then have left out a token or an operand,
// so a rule that measures or rewrites that text has to ask first.
func touchesSyntaxError(file *shimast.SourceFile, node *shimast.Node) bool {
  for _, diagnostic := range file.Diagnostics() {
    if diagnostic.Pos() <= node.End() && diagnostic.End() >= node.Pos() {
      return true
    }
  }
  return false
}
