package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestReactJSXNoUndefDeclarationsCollectedOncePerFile verifies the declarations
// of a file are collected once, whatever the number of its tags.
//
// react/jsx-no-undef once walked the whole file for every component, so a file
// with E elements needed E walks. It now asks the scopes that the rules of a file
// share via fileMemo and cycle-shared scopes.
//
//  1. Build three files with 50, 500 and 2000 undeclared tags.
//  2. Run react/jsx-no-undef over them and verify every finding, then verify
//     that lexicalScopesKey keeps a single *lexicalScopes pointer across every
//     JSX element in each file and reuses a pre-seeded sentinel without
//     re-walking the file.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on three parsed files, and fileMemo pointer/sentinel checks verify lexical scopes are collected once per file without production counters.
// @evidence contracts/testing.md#independent-expectations Each authored tag lacks a declaration, fixing the finding count, and a memoized lexicalScopes collector must retain one pointer identity across every tag in a file.
// @evidence contracts/testing.md#distinguishing-cases The files hold 50, 500 and 2000 tags, so per-tag recomputation would produce distinct pointers or overwrite the pre-seeded sentinel.
// @evidence contracts/testing.md#execution-ownership Pure in-memory parses and Engine/Context checks with no global counter or runAlone serialization.
func TestReactJSXNoUndefDeclarationsCollectedOncePerFile(t *testing.T) {
  makeFile := func(name string, tags int) *shimast.SourceFile {
    return parseTSXFile(t, name, "const App = () => (\n  <div>\n"+strings.Repeat("    <Missing />\n", tags)+"  </div>\n);\nJSON.stringify(App);\n")
  }
  files := []*shimast.SourceFile{
    makeFile("/virtual/jsx-scale-a.tsx", 50),
    makeFile("/virtual/jsx-scale-b.tsx", 500),
    makeFile("/virtual/jsx-scale-c.tsx", 2000),
  }

  engine := NewEngine(RuleConfig{"react/jsx-no-undef": SeverityError})
  engine.SetSerial(true)

  findings := engine.Run(files, nil)
  if err := validateSemanticRuleFindings(RuleConfig{"react/jsx-no-undef": SeverityError}, findings); err != nil {
    t.Fatalf("invalid undeclared-component findings: %v", err)
  }
  if want := 50 + 500 + 2000; len(findings) != want {
    t.Errorf("react/jsx-no-undef reports %d tags, want %d", len(findings), want)
  }

  rule := LookupRule("react/jsx-no-undef")
  for _, sf := range files {
    memo := &fileMemo{}
    ctx := &Context{File: sf, Severity: SeverityError, rule: rule, fileMemo: memo, collect: func(*Finding) {}}
    var first *lexicalScopes
    forEachFileNode(ctx, shimast.KindJsxSelfClosingElement, func(node *shimast.Node) {
      rule.Check(ctx, node)
      cached, ok := ctx.fileValue(lexicalScopesKey{})
      if !ok {
        t.Fatalf("%s: lexicalScopesKey not populated", sf.FileName())
      }
      scopes := cached.(*lexicalScopes)
      if first == nil {
        first = scopes
      } else if scopes != first {
        t.Fatalf("%s: lexicalScopes recomputed across JSX tags", sf.FileName())
      }
    })
    sentinel := &lexicalScopes{opened: map[*shimast.Node]*lexicalScope{}}
    seeded := &Context{File: sf, fileMemo: &fileMemo{values: map[any]any{lexicalScopesKey{}: sentinel}}}
    if got := lexicalScopesOf(seeded, sf.AsNode()); got != sentinel {
      t.Fatalf("%s: lexicalScopesOf ignored pre-seeded fileMemo sentinel", sf.FileName())
    }
  }
}
