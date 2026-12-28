package linthost

import (
  "sort"
  "strconv"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestEngineRunParallelMatchesSerialFindingSet verifies that the engine's
// parallel file walk produces the same set of findings as the serial walk.
//
// Engine.Run dispatches each user source file to a goroutine when no
// type-aware rule is active and SetSerial was not set. Per-file Contexts
// are rebuilt locally, so each goroutine writes only to its own findings
// slice; the merge step concatenates per-file slices in source-file order.
// This pins that contract: parallel and serial paths return the same
// findings (order-independent), with no doubles and no drops, on a
// multi-file program.
//
//  1. Parse three virtual files with four var violations and one let control.
//  2. Run the engine over them in serial and in parallel mode.
//  3. Sort each finding list by (path, rule, pos), and require the authored one
//     of both.
//
// @evidence contracts/testing.md#behavioral-verification Both serial and parallel Engine.Run produce the four authored no-var errors across three sources at the literal positions, so the two finding sets agree.
// @evidence contracts/testing.md#independent-expectations Literal source paths and var offsets 0,0,11,11 define the expected fingerprint independently of either engine run, while rule message and severity distinguish a shared wrong policy in both paths.
// @evidence contracts/testing.md#distinguishing-cases Three files with singleton, repeated and mixed let/var statements distinguish loss, duplication and false reporting, whatever the order in which the files end.
// @evidence contracts/testing.md#execution-ownership Two actual Engine instances walk the same parsed virtual files directly in one Go process; SetSerial controls dispatch without a separate native process or installation.
func TestEngineRunParallelMatchesSerialFindingSet(t *testing.T) {
  files := []*shimast.SourceFile{
    parseTSFile(t, "/virtual/a.ts", "var a = 1;\n"),
    parseTSFile(t, "/virtual/b.ts", "var b = 2;\nvar bb = 3;\n"),
    parseTSFile(t, "/virtual/c.ts", "let c = 4;\nvar c2 = 5;\n"),
  }

  serial := NewEngine(RuleConfig{"no-var": SeverityError})
  serial.SetSerial(true)
  serialFindings := serial.Run(files, nil)
  parallel := NewEngine(RuleConfig{"no-var": SeverityError})
  parallelFindings := parallel.Run(files, nil)

  const expected = "/virtual/a.ts|no-var|0\n/virtual/b.ts|no-var|0\n/virtual/b.ts|no-var|11\n/virtual/c.ts|no-var|11"
  for label, findings := range map[string][]*Finding{"serial": serialFindings, "parallel": parallelFindings} {
    if got := parallelFindingFingerprint(findings); got != expected {
      t.Errorf("%s findings differ from authored source positions:\n%s", label, got)
    }
    for _, finding := range findings {
      if finding.Severity != SeverityError || finding.Message != "Unexpected var, use let or const instead." {
        t.Errorf("%s finding lost no-var policy: %+v", label, finding)
      }
    }
  }
}

// parallelFindingFingerprint renders a finding slice as a sorted joined
// string keyed on (file, rule, position) so the comparison is independent
// of the order goroutines happen to complete in.
func parallelFindingFingerprint(findings []*Finding) string {
  rows := make([]string, 0, len(findings))
  for _, f := range findings {
    name := ""
    if f.File != nil {
      name = string(f.File.FileName())
    }
    rows = append(rows, name+"|"+f.Rule+"|"+strconv.Itoa(f.Pos))
  }
  sort.Strings(rows)
  return strings.Join(rows, "\n")
}
