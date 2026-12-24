// unicorn/no-useless-switch-case: a `case` clause with no statements
// that sits immediately above the `default` clause falls through to
// `default` for free — the value it matches would have hit `default`
// regardless. Keeping the empty case adds noise without changing the
// switch's behavior, so the rule reports it.
//
// AST-only: visit each `SwitchStatement`, walk its case-block clauses,
// and report every `CaseClause` in the run of empty ones that ends at the
// `DefaultClause`. The
// empty-body check distinguishes intentional grouped cases that share a
// non-trivial body from the redundant fall-into-default shape.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-switch-case.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessSwitchCase struct{}

func (unicornNoUselessSwitchCase) Name() string { return "unicorn/no-useless-switch-case" }
func (unicornNoUselessSwitchCase) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSwitchStatement}
}
func (unicornNoUselessSwitchCase) Check(ctx *Context, node *shimast.Node) {
  sw := node.AsSwitchStatement()
  if sw == nil || sw.CaseBlock == nil {
    return
  }
  block := sw.CaseBlock.AsCaseBlock()
  if block == nil || block.Clauses == nil {
    return
  }
  // first is where the run of empty cases above the current clause starts.
  first := 0
  for i, clause := range block.Clauses.Nodes {
    if clause.Kind == shimast.KindDefaultClause {
      for _, useless := range block.Clauses.Nodes[first:i] {
        ctx.Report(useless, "Useless `case` clause — it falls through to the `default` which would handle this value anyway.")
      }
      return
    }
    if statements := clause.CaseOrDefaultClauseData().Statements; statements != nil && len(statements.Nodes) != 0 {
      first = i + 1
    }
  }
}

func init() {
  Register(unicornNoUselessSwitchCase{})
}
