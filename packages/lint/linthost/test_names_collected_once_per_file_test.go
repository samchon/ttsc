package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestNamesCollectedOncePerFile verifies the rules for test files read the
// names of a file and the uses of its variables once, whatever they ask.
//
// Every call asks whether it starts at a function of the runner, and every
// promise in a variable asks who reads that variable. A search of the file for
// each question would take quadratic time in a long test file.
//
//  1. Build three files with 50, 500 and 2000 tests that lose two promises.
//  2. Run four rules of three families and require every finding, then verify
//     that one shared fileMemo populates testNamesKey and variableReadsKey once
//     per file and preserves pointer identity across all calls and rules (and
//     reuses pre-seeded sentinels without recomputing).
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run executes four registered rules over the files, and shared fileMemo pointer/sentinel checks prove single collection per file without production counters.
// @evidence contracts/testing.md#independent-expectations Each authored test is focused and leaves two promises unread, fixing the finding count, and memoized test-name and variable-read tables must keep one identity per file across all calls and rules.
// @evidence contracts/testing.md#distinguishing-cases 50/500/2000 tests across four rules separate per-call or per-rule collection from single per-file memoization, and pre-seeded sentinels distinguish reuse from recomputation.
// @evidence contracts/testing.md#execution-ownership Three parsed texts, one serial engine, and in-memory Context checks need no Program, global lock, or process.
func TestTestNamesCollectedOncePerFile(t *testing.T) {
  want := 0
  makeFile := func(name string, tests int) *shimast.SourceFile {
    want += 4 * tests
    return parseTSFile(t, name, "import { screen, waitFor } from \"@testing-library/react\";\n"+
      strings.Repeat("test.only(\"a\", async () => { const p = screen.findByText(\"b\"); const q = waitFor(c); });\n", tests))
  }
  files := []*shimast.SourceFile{
    makeFile("/virtual/names-a.ts", 50),
    makeFile("/virtual/names-b.ts", 500),
    makeFile("/virtual/names-c.ts", 2000),
  }
  engine := NewEngine(RuleConfig{
    "jest/no-focused-tests":               SeverityError,
    "testing-library/await-async-queries": SeverityError,
    "testing-library/await-async-utils":   SeverityError,
    "vitest/no-focused-tests":             SeverityError,
  })
  engine.SetSerial(true)

  if got := len(engine.Run(files, nil)); got != want {
    t.Errorf("the rules report %d findings, want %d", got, want)
  }

  jestRule := LookupRule("jest/no-focused-tests")
  vitestRule := LookupRule("vitest/no-focused-tests")
  queriesRule := LookupRule("testing-library/await-async-queries")
  utilsRule := LookupRule("testing-library/await-async-utils")
  for _, sf := range files {
    memo := &fileMemo{}
    ctxJest := &Context{File: sf, Severity: SeverityError, rule: jestRule, fileMemo: memo, collect: func(*Finding) {}}
    ctxVitest := &Context{File: sf, Severity: SeverityError, rule: vitestRule, fileMemo: memo, collect: func(*Finding) {}}
    ctxQueries := &Context{File: sf, Severity: SeverityError, rule: queriesRule, fileMemo: memo, collect: func(*Finding) {}}
    ctxUtils := &Context{File: sf, Severity: SeverityError, rule: utilsRule, fileMemo: memo, collect: func(*Finding) {}}

    jestRule.Check(ctxJest, sf.AsNode())
    firstNamesVal, ok := ctxJest.fileValue(testNamesKey{unitTestTool})
    if !ok {
      t.Fatalf("%s: testNamesKey not populated", sf.FileName())
    }
    firstNames := firstNamesVal.(*testNames)
    vitestRule.Check(ctxVitest, sf.AsNode())
    if got, _ := ctxVitest.fileValue(testNamesKey{unitTestTool}); got.(*testNames) != firstNames {
      t.Fatalf("%s: vitest rule recomputed unitTestTool names", sf.FileName())
    }

    queriesRule.Check(ctxQueries, sf.AsNode())
    firstReadsVal, ok := ctxQueries.fileValue(variableReadsKey{})
    if !ok {
      t.Fatalf("%s: variableReadsKey was never populated", sf.FileName())
    }
    firstReadsPtr := reflect.ValueOf(firstReadsVal).Pointer()
    utilsRule.Check(ctxUtils, sf.AsNode())
    if got, _ := ctxUtils.fileValue(variableReadsKey{}); reflect.ValueOf(got).Pointer() != firstReadsPtr {
      t.Fatalf("%s: testing-library/await-async-utils recomputed variableReadsKey", sf.FileName())
    }

    sentinelNames := &testNames{tool: unitTestTool}
    sentinelReads := map[*lexicalBinding][]*shimast.Node{}
    seeded := &Context{File: sf, fileMemo: &fileMemo{values: map[any]any{
      testNamesKey{unitTestTool}: sentinelNames,
      variableReadsKey{}:         sentinelReads,
    }}}
    if testNamesOf(seeded, unitTestTool) != sentinelNames {
      t.Fatalf("%s: testNamesOf ignored pre-seeded fileMemo sentinel", sf.FileName())
    }
    if reflect.ValueOf(variableReadsOf(seeded)).Pointer() != reflect.ValueOf(sentinelReads).Pointer() {
      t.Fatalf("%s: variableReadsOf ignored pre-seeded fileMemo sentinel", sf.FileName())
    }
  }
}
