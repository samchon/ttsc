package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// assertSolidFindings runs the requested solid rules over one virtual component
// and compares the normalized findings with the expectation list.
func assertSolidFindings(t *testing.T, source string, rules RuleConfig, expected []ruleExpectation) {
  t.Helper()
  engine := NewEngine(rules)
  file := parseTSXFile(t, "/virtual/component.tsx", source)
  findings := engine.Run([]*shimast.SourceFile{file}, nil)
  assertSolidExpectations(t, file, findings, expected)
  recordExpectedBehavioralWitnesses(t, expected, behavioralWitnessEngine)
}

func assertSolidExpectations(
  t *testing.T,
  file *shimast.SourceFile,
  findings []*Finding,
  expected []ruleExpectation,
) {
  t.Helper()
  for _, finding := range findings {
    if finding.engineFailure {
      t.Fatalf("unexpected engine failure: %+v", finding)
    }
  }
  actual := normalizeRuleFindings(file, findings)
  if len(actual) != len(expected) {
    t.Fatalf("want %v, got %v", expected, actual)
  }
  for i := range expected {
    if actual[i] != expected[i] {
      t.Fatalf("[%d]: want %+v, got %+v; all findings=%+v", i, expected[i], actual[i], actual)
    }
  }
}
