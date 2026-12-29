// idLength reports declared names shorter than two characters.
//
// Unlike ESLint it leaves object keys, assignments and references alone.
// https://eslint.org/docs/latest/rules/id-length
package linthost

import (
  "strconv"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// idLengthMinimum is the default minimum of ESLint.
const idLengthMinimum = 2

type idLength struct{}

func (idLength) Name() string           { return "id-length" }
func (idLength) Visits() []shimast.Kind { return namingRuleDeclarationKinds }
func (idLength) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindImportSpecifier && node.AsImportSpecifier().PropertyName == nil {
    // The other module chose this name.
    return
  }
  for _, name := range namingRuleDeclaredNames(node) {
    if length := idLengthOf(declaredNameText(name)); length > 0 && length < idLengthMinimum {
      ctx.Report(name, "Identifier name '"+name.Text()+"' is too short (< "+strconv.Itoa(idLengthMinimum)+").")
    }
  }
}

// idLengthOf counts the characters a reader sees. Marks and joiners belong to
// the character before them.
func idLengthOf(name string) int {
  length := 0
  for _, char := range name {
    if !unicode.Is(unicode.M, char) && char != '\u200c' && char != '\u200d' {
      length++
    }
  }
  return length
}

func init() {
  Register(idLength{})
}
