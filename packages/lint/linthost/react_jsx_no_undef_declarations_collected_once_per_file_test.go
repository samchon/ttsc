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
// share. The count tells the collections from the tags. It measures no time.
//
//  1. Build three files with 50, 500 and 2000 undeclared tags.
//  2. Run react/jsx-no-undef over them and read the counter of the collections.
//  3. Require one finding for each tag and one collection for each file.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on three parsed files, and its findings and the counter of the real collection are read.
// @evidence contracts/testing.md#independent-expectations Each authored tag lacks a declaration, which fixes the number of findings, and one collection for a file is the cost the rule promises.
// @evidence contracts/testing.md#distinguishing-cases The files hold 50, 500 and 2000 tags, so a collection for each tag would give 2550 and not 3.
// @evidence contracts/testing.md#execution-ownership The test runs without others beside it, because every rule that reads a scope adds to the counter.
func TestReactJSXNoUndefDeclarationsCollectedOncePerFile(t *testing.T) {
  runAlone(t)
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

  before := lexicalScopesCollectCount.Load()
  findings := engine.Run(files, nil)
  if err := validateSemanticRuleFindings(RuleConfig{"react/jsx-no-undef": SeverityError}, findings); err != nil {
    t.Fatalf("invalid undeclared-component findings: %v", err)
  }
  if want := 50 + 500 + 2000; len(findings) != want {
    t.Errorf("react/jsx-no-undef reports %d tags, want %d", len(findings), want)
  }
  if got := lexicalScopesCollectCount.Load() - before; got != int64(len(files)) {
    t.Errorf("the scopes were collected %d times for %d files", got, len(files))
  }
}
