// camelcase reports declared names that are neither camelCase nor PascalCase:
// an underscore between two characters, as in snake_case. Underscores at either
// end and names without a lower-case letter (`MAX_VALUE`) are fine.
//
// Unlike ESLint it leaves object keys, assignments, labels and references alone.
// https://eslint.org/docs/latest/rules/camelcase
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type camelcase struct{}

func (camelcase) Name() string           { return "camelcase" }
func (camelcase) Visits() []shimast.Kind { return namingRuleDeclarationKinds }
func (camelcase) Check(ctx *Context, node *shimast.Node) {
  for _, name := range namingRuleDeclaredNames(node) {
    if !isCamelOrPascalCaseName(declaredNameText(name)) {
      ctx.Report(name, "Identifier '"+name.Text()+"' is not in camelCase.")
    }
  }
}

func isCamelOrPascalCaseName(name string) bool {
  body := strings.Trim(name, "_")
  return !strings.Contains(body, "_") || strings.ToUpper(body) == body
}

func init() {
  Register(camelcase{})
}
