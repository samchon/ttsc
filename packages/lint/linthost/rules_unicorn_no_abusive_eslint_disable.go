// unicorn/no-abusive-eslint-disable: a disable directive that names no rule
// suppresses every rule for its scope. That hides findings nobody meant to
// accept, so the rule requires each directive to name the rules it silences. A
// description (`-- reason`) names none, and `lint-disable` is the same
// directive.
//
// File-level dispatch: visit `KindSourceFile` once per file and read its
// comments with the directive parser of the engine, so the rule and the
// suppression agree on what a directive is.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-abusive-eslint-disable.md
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// unicornNoAbusiveEslintDisableRule is the rule that a directive without a
// rule list does not suppress.
const unicornNoAbusiveEslintDisableRule = "unicorn/no-abusive-eslint-disable"

type unicornNoAbusiveEslintDisable struct{}

func (unicornNoAbusiveEslintDisable) Name() string { return unicornNoAbusiveEslintDisableRule }
func (unicornNoAbusiveEslintDisable) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (unicornNoAbusiveEslintDisable) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  src := ctx.File.Text()
  forEachFileComment(ctx, func(_ shimast.Kind, start, end int) {
    directive, ok := parseLintDirectiveComment(src[start:end])
    if ok && directive.kind != lintDirectiveEnable && directive.rules.all {
      ctx.ReportRange(start, end, "Specify the rules to disable in each `eslint-disable*` directive.")
    }
  })
}

func init() {
  Register(unicornNoAbusiveEslintDisable{})
}
