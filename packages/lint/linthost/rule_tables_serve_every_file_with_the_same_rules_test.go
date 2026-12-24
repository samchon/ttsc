package linthost

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestRuleTablesServeEveryFileWithTheSameRules verifies files that enable the
// same rules share one dispatch table, and a rule gets a Context only in a file
// that holds a node for it.
//
// Every walk of every file once built its own table and a Context for each
// enabled rule, which made up over a quarter of all memory a full check
// allocated.
//
//  1. Bind three files, of which the last turns one rule off.
//  2. Require one table for the first two and another for the last.
//  3. Walk them and require the Contexts and calls of the visited rules only,
//     with one Context for both kinds of one rule.
//  4. Bind one file for each cache scope and require the rules of that scope.
//
// @evidence contracts/testing.md#behavioral-verification The engine binds and walks parsed files with registered rules that record the Context of each call.
// @evidence contracts/testing.md#independent-expectations The authored sources fix which rules meet a node; table identity and the number of Contexts follow from the enabled rules alone.
// @evidence contracts/testing.md#distinguishing-cases A rule with two visited kinds, a rule without a node and a file that turns a rule off separate sharing by rule set from sharing by engine and from eager binding.
// @evidence contracts/testing.md#execution-ownership Three virtual files need no Program, checker or process.
func TestRuleTablesServeEveryFileWithTheSameRules(t *testing.T) {
  calls := map[string][]*Context{}
  record := func(name string, kinds ...shimast.Kind) *passRule {
    return &passRule{name: name, kinds: kinds, check: func(ctx *Context, _ *shimast.Node) {
      calls[name] = append(calls[name], ctx)
    }}
  }
  both := record("test/table-both", shimast.KindVariableStatement, shimast.KindDebuggerStatement)
  debugger := record("test/table-debugger", shimast.KindDebuggerStatement)
  absent := record("test/table-absent", shimast.KindClassDeclaration)
  registry := newPassRuleEngine(t, both, debugger, absent).registry
  files := passFiles(t, "table", 3, "var value = 1;\ndebugger;\n")
  enabled := RuleConfig{both.name: SeverityError, debugger.name: SeverityError, absent.name: SeverityError}
  engine := registry.newEngine(leaseObservingConfig{RuleConfig: enabled, resolve: func(fileName string) ResolvedRuleConfig {
    rules := RuleConfig{both.name: SeverityError, debugger.name: SeverityError, absent.name: SeverityError}
    if fileName == string(files[2].FileName()) {
      rules[debugger.name] = SeverityOff
    }
    return ResolvedRuleConfig{Rules: rules}
  }}, false)

  lint := &packageLint{engine: engine, affected: allFilesAffected(), cycle: &cycleMemo{}}
  bindings := make([]*ruleBinding, len(files))
  for i, file := range files {
    f := &fileLint{lint: lint, file: file}
    f.prepare()
    bindings[i] = engine.bindFileRules(f, &f.syntax, bothPasses)
    f.syntax.walk(f, bindings[i])
  }
  if bindings[0].ruleTable != bindings[1].ruleTable {
    t.Error("two files with the same rules have different tables")
  }
  if bindings[0].ruleTable == bindings[2].ruleTable {
    t.Error("a file that turns a rule off shares the table of files that keep it")
  }
  for i, want := range []int{2, 2, 1} {
    contexts := slices.DeleteFunc(slices.Clone(bindings[i].contexts), func(ctx *Context) bool { return ctx == nil })
    if len(contexts) != want {
      t.Errorf("file %d made %d Contexts, want %d", i, len(contexts), want)
    }
  }
  if len(calls[debugger.name]) != 2 || len(calls[absent.name]) != 0 {
    t.Errorf("calls = %d and %d, want 2 and 0", len(calls[debugger.name]), len(calls[absent.name]))
  }
  if got := calls[both.name]; len(got) != 6 || got[0] != got[1] || got[1] == got[2] || got[4] != got[5] {
    t.Errorf("a rule did not keep one Context per file over its kinds: %v", got)
  }

  // Each scope list numbers its rules from zero, so the first rule of either
  // list sets the same bit.
  ast, types := record("test/table-ast"), record("test/table-types")
  ast.scope, types.scope = publicrule.FileCacheAST, publicrule.FileCacheTypes
  scoped := newPassRuleEngine(t, ast, types)
  resolved := ResolvedRuleConfig{Rules: RuleConfig{ast.name: SeverityError, types.name: SeverityError}}
  for _, row := range []struct {
    scopes ruleScopes
    want   []string
  }{
    {scopes: astScope, want: []string{ast.name}},
    {scopes: typeScope, want: []string{types.name}},
    {scopes: everyScope, want: []string{ast.name, types.name}},
  } {
    f := &fileLint{lint: &packageLint{engine: scoped}, file: files[0], scopes: row.scopes}
    f.entry.resolved = resolved
    var bound []string
    for _, rule := range scoped.bindFileRules(f, &f.syntax, bothPasses).rules {
      bound = append(bound, rule.name)
    }
    slices.Sort(bound)
    if !slices.Equal(bound, row.want) {
      t.Errorf("scopes %b bind %v, want %v", row.scopes, bound, row.want)
    }
  }
}
