package linthost

import (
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
//  2. Run two security rules over them and read the counter around it.
//  3. Require a finding for each call and one search for each file.
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run executes two registered rules over the files, and the counter tells how often they searched one.
// @evidence contracts/testing.md#independent-expectations Three files need three searches whatever their number of calls, and each authored call passes a value that was assigned at run time.
// @evidence contracts/testing.md#distinguishing-cases The numbers of calls separate a search for each call, and the second rule a search for each rule.
// @evidence contracts/testing.md#execution-ownership Three parsed texts and one serial engine need no Program, benchmark or process.
func TestSecurityBindingsCollectedOncePerFile(t *testing.T) {
  runAlone(t)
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

  before := securityWrittenCollectCount.Load()
  if got := len(engine.Run(files, nil)); got != want {
    t.Errorf("the rules report %d calls, want %d", got, want)
  }
  if got := securityWrittenCollectCount.Load() - before; got != int64(len(files)) {
    t.Errorf("the rules searched %d files %d times", len(files), got)
  }
}
