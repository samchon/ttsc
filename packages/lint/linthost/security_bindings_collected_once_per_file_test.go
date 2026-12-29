package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSecurityBindingsCollectedOncePerFile verifies the security rules search a
// file for its written bindings once, not once for each call or rule.
//
// Whether `command` keeps its first value decides every call below. A search
// for each of them would take quadratic time in a file of calls.
//
//  1. Build three files with 50, 500 and 2000 calls that read `command`.
//  2. Run both security rules through Engine.Run and verify every expected
//     finding, then verify on each file that one shared fileMemo populates
//     bindingFacts.written once and preserves its exact map identity across all
//     calls and both rules (and reuses a pre-seeded written map without
//     recomputing).
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run executes both registered rules over the files, and shared fileMemo pointer/sentinel checks prove single collection per file without production counters.
// @evidence contracts/testing.md#independent-expectations Each authored call passes a reassigned binding, fixing the finding count, and a memoized written-bindings table must retain one map identity across every call and rule.
// @evidence contracts/testing.md#distinguishing-cases 50/500/2000 calls across two rules separate per-call or per-rule collection from single per-file memoization, and a pre-seeded sentinel distinguishes reuse from recomputation.
// @evidence contracts/testing.md#execution-ownership Three parsed texts, one serial engine, and in-memory Context checks need no Program, global lock, or process.
func TestSecurityBindingsCollectedOncePerFile(t *testing.T) {
  want := 0
  makeFile := func(name string, calls int) *shimast.SourceFile {
    want += calls + 1
    return parseTSFile(t, name, "import child from \"child_process\";\n"+
      "let command = \"ls\";\n"+
      "command = String(Math.random());\n"+
      "require(command);\n"+
      strings.Repeat("child.exec(command);\n", calls))
  }
  files := []*shimast.SourceFile{
    makeFile("/virtual/security-scale-a.ts", 50),
    makeFile("/virtual/security-scale-b.ts", 500),
    makeFile("/virtual/security-scale-c.ts", 2000),
  }
  engine := NewEngine(RuleConfig{
    "security/detect-child-process":       SeverityError,
    "security/detect-non-literal-require": SeverityError,
  })
  engine.SetSerial(true)

  if got := len(engine.Run(files, nil)); got != want {
    t.Errorf("the rules report %d calls, want %d", got, want)
  }

  childRule := LookupRule("security/detect-child-process")
  requireRule := LookupRule("security/detect-non-literal-require")
  for _, sf := range files {
    memo := &fileMemo{}
    ctx1 := &Context{File: sf, Severity: SeverityError, rule: requireRule, fileMemo: memo, collect: func(*Finding) {}}
    ctx2 := &Context{File: sf, Severity: SeverityError, rule: childRule, fileMemo: memo, collect: func(*Finding) {}}
    var firstFacts *bindingFacts
    var firstWritten uintptr
    forEachFileNode(ctx1, shimast.KindCallExpression, func(node *shimast.Node) {
      requireRule.Check(ctx1, node)
      childRule.Check(ctx2, node)
      facts := bindingFactsOf(ctx1)
      if firstFacts == nil && facts.written != nil {
        firstFacts = facts
        firstWritten = reflect.ValueOf(facts.written).Pointer()
      } else if firstFacts != nil {
        if facts != firstFacts || reflect.ValueOf(facts.written).Pointer() != firstWritten {
          t.Fatalf("%s: bindingFacts.written was recomputed across calls/rules", sf.FileName())
        }
      }
    })
    if firstFacts == nil || firstWritten == 0 {
      t.Fatalf("%s: expected bindingFacts.written to be populated once", sf.FileName())
    }
    sentinel := map[*lexicalBinding]bool{}
    sentinelFacts := &bindingFacts{modules: map[*lexicalBinding]*modulePath{}, written: sentinel}
    seeded := &Context{File: sf, fileMemo: &fileMemo{values: map[any]any{bindingFactsKey{}: sentinelFacts}}}
    if bindingFactsOf(seeded).writes(seeded, nil) || reflect.ValueOf(bindingFactsOf(seeded).written).Pointer() != reflect.ValueOf(sentinel).Pointer() {
      t.Fatalf("%s: writes() replaced pre-seeded written map instead of reusing it", sf.FileName())
    }
  }
}
