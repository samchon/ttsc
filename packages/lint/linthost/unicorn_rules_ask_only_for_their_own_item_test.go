package linthost

import (
  "fmt"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornRulesAskOnlyForTheirOwnItem verifies five unicorn rules look at the
// uses of the item they judge, however many items the file holds (#2940).
//
// Each one searched a list of the whole file per array, `process.exit()`,
// property, renamed binding or read, so a long file cost the square of its
// length.
//
//  1. Judge many arrays and many exits of one file. Count the uses that belong to
//     each array, and change the prepared answers, which a new search would not
//     follow.
//  2. Sort the uses of an object with many properties. Count them per property,
//     and require one sorting for the uses that reach every property.
//  3. Rename one parameter in each of many functions. Count the scopes that each
//     one asks for while the earlier renames pile up.
//  4. Collect many destructured objects. Count the declarations and writes behind
//     each read.
//  5. Rename where a capture forbids the name and where it does not, because the
//     prepared scopes have to give the answers of the search.
//
// @evidence contracts/testing.md#behavioral-verification The registered rules and the tables they prepare run over parsed files, one of them with the checker of an in-memory Program, and applied renames are compared.
// @evidence contracts/testing.md#independent-expectations The authored sources use every item a fixed number of times, so each total is that number times the items, and ECMAScript scoping decides the renames.
// @evidence contracts/testing.md#distinguishing-cases A search of the file gives a total that grows with the square of the items, and a captured read separates two renames that are alike otherwise.
// @evidence contracts/testing.md#execution-ownership In-memory sources run in the lint Go process, without a clock or a disk project.
func TestUnicornRulesAskOnlyForTheirOwnItem(t *testing.T) {
  const items = 40
  repeat := func(line string) string {
    var text strings.Builder
    for index := range items {
      text.WriteString(strings.ReplaceAll(line, "#", fmt.Sprint(index)))
    }
    return text.String()
  }
  // reports runs a rule over the nodes it visits, all with one memo.
  reports := func(name string, ctx *Context) int {
    rule, count := LookupRule(name), 0
    for _, kind := range rule.Visits() {
      forEachFileNode(ctx, kind, func(node *shimast.Node) {
        rule.Check(&Context{File: ctx.File, Severity: SeverityError, rule: rule, fileMemo: ctx.fileMemo, collect: func(*Finding) { count++ }}, node)
      })
    }
    return count
  }

  arrays := &Context{File: parseTS(t, repeat("const a# = [1];\nf(a#.includes(1), a#.includes(2));\n")), fileMemo: &fileMemo{}}
  if got := reports("unicorn/prefer-set-has", arrays); got != items {
    t.Errorf("%d arrays reported, want %d", got, items)
  }
  uses := 0
  for index := range items {
    uses += len(unicornUsesByName(arrays)[fmt.Sprintf("a%d", index)])
  }
  if uses != 2*items {
    t.Errorf("the arrays compare %d uses, want %d", uses, 2*items)
  }
  arrays.setFileValue(unicornUsesByNameKey{}, map[string][]*shimast.Node{})
  if got := reports("unicorn/prefer-set-has", arrays); got != 0 {
    t.Errorf("the file was searched again and %d arrays reported", got)
  }

  exits := &Context{File: parseTS(t, strings.Repeat("process.exit(1);\n", items)), fileMemo: &fileMemo{}}
  if got := reports("unicorn/no-process-exit", exits); got != items {
    t.Errorf("%d exits reported, want %d", got, items)
  }
  exits.setFileValue(unicornLoadsWorkerThreadsKey{}, true)
  if got := reports("unicorn/no-process-exit", exits); got != 0 {
    t.Errorf("the file was searched again and %d exits reported", got)
  }

  // readsOf returns the uses of the variable `o` in value position.
  readsOf := func(source string) []unusedPropertiesReference {
    var references []unusedPropertiesReference
    walkDescendants(parseTS(t, source).AsNode(), func(node *shimast.Node) {
      if identifierText(node) == "o" && isValueReference(node) {
        references = append(references, unusedPropertiesReference{node: node})
      }
    })
    return references
  }
  properties := unusedPropertiesUsesOf(readsOf(repeat("f(o.p#);\n")))
  compared := 0
  for index := range items {
    compared += len(properties.byKey[unusedPropertiesKey{class: "string", text: fmt.Sprintf("p%d", index), ok: true}])
  }
  if compared != items || len(properties.byKey) != items || len(properties.every) != 0 || properties.escapes {
    t.Errorf("%d uses for %d keys, %d for every key, escaped %v, want one for each of %d keys", compared, len(properties.byKey), len(properties.every), properties.escapes, items)
  }
  tables := unusedPropertiesUsesOf(readsOf(repeat("f(o[k].p#);\n")))
  if len(tables.every) != items || len(tables.inside().byKey) != items || tables.inside() != tables.inside() {
    t.Errorf("%d uses reach every property and name %d keys inside, want %d of both, sorted once", len(tables.every), len(tables.inside().byKey), items)
  }

  generated, asked := map[string]*unicornPreventAbbreviationsRenames{}, 0
  walkDescendants(parseTS(t, repeat("function g#(cur) { return cur; }\n")).AsNode(), func(node *shimast.Node) {
    if node.Kind != shimast.KindFunctionDeclaration {
      return
    }
    parameter := node.Parameters()[0]
    binding := &unicornPreventAbbreviationsBinding{
      declaration: parameter,
      nameNode:    parameter.Name(),
      name:        "cur",
      scope:       node,
      references:  []*shimast.Node{node.Body().Statements()[0].Expression()},
    }
    uses := unicornPreventAbbreviationsUsesOf(binding)
    asked += len(uses.scopes) + len(uses.below)
    if unicornPreventAbbreviationsGeneratedNameCollides(generated["current"], binding.scope, uses) {
      t.Errorf("the parameter at %d collides with one of another function", node.Pos())
    }
    unicornPreventAbbreviationsAddRename(generated, "current", binding, uses)
  })
  if asked != items || len(generated["current"].declared) != items {
    t.Errorf("%d renames ask for %d scopes, want %d of both", len(generated["current"].declared), asked, items)
  }

  program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
    "tsconfig.json": lintProjectConfig(t, "main.ts"),
    "src/main.ts":   repeat("declare const o#: { a: number };\nconst { a: a# } = o#;\nvoid [a#, o#.a];\no#.a = 1;\n"),
  }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if program != nil {
    defer program.close()
  }
  if err != nil || len(diagnostics) != 0 || program == nil || program.checker == nil {
    t.Fatalf("loadProgram: %v %+v", err, diagnostics)
  }
  state := newUnicornConsistentDestructuringState(&Context{File: program.userSourceFiles()[0], Checker: program.checker, fileMemo: &fileMemo{}})
  behind := 0
  for _, member := range state.members {
    root, _ := state.rootOf(member.Expression())
    behind += len(state.declarations["a"][root]) + len(state.rootWrites[root.symbol]) +
      len(state.memberWrites[unicornConsistentDestructuringMember{root: root, property: "a"}])
  }
  if len(state.members) != 2*items || behind != 4*items {
    t.Errorf("%d members compare %d declarations and writes, want %d and %d", len(state.members), behind, 2*items, 4*items)
  }

  for source, want := range map[string]string{
    "function outer(curr) { return function inner(cur) { return [curr, cur]; }; }\n":                           "function outer(current) { return function inner(current_) { return [current, current_]; }; }\n",
    "function outer(curr) { f(curr); return function inner(cur) { return cur; }; }\n":                          "function outer(current) { f(current); return function inner(current) { return current; }; }\n",
    "function outer() { function inner(cur) { return [cur, curr]; } const curr = 1; return [inner, curr]; }\n": "function outer() { function inner(current) { return [current, current_]; } const current_ = 1; return [inner, current_]; }\n",
  } {
    assertFixSnapshot(t, unicornPreventAbbreviationsRuleName, source, want)
  }
}
