package linthost

import (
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
//  2. Run four rules of three families and read both counters around the run.
//  3. Require every finding and one collection of each kind for each file.
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run executes four registered rules over the files, and the counters tell how often they searched one.
// @evidence contracts/testing.md#independent-expectations Three files need three collections of each kind whatever their number of tests, and each authored test is focused and leaves two promises unread.
// @evidence contracts/testing.md#distinguishing-cases The numbers of tests separate a search for each call, and the four rules a search for each rule.
// @evidence contracts/testing.md#execution-ownership Three parsed texts and one serial engine need no Program, benchmark or process.
func TestTestNamesCollectedOncePerFile(t *testing.T) {
  runAlone(t)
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

  names, reads := testNamesCollectCount.Load(), variableReadsCollectCount.Load()
  if got := len(engine.Run(files, nil)); got != want {
    t.Errorf("the rules report %d findings, want %d", got, want)
  }
  if got := testNamesCollectCount.Load() - names; got != int64(len(files)) {
    t.Errorf("the rules collected the test names of %d files %d times", len(files), got)
  }
  if got := variableReadsCollectCount.Load() - reads; got != int64(len(files)) {
    t.Errorf("the rules collected the variable reads of %d files %d times", len(files), got)
  }
}
