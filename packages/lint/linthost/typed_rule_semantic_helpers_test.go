package linthost

import "testing"

func assertTypedRuleRenderedErrors(t *testing.T, ruleName, stderr string, expectedLines ...int) {
  t.Helper()
  findings := []ruleExpectation{}
  for _, finding := range renderedRuleFindings(t, stderr, "main.ts") {
    if finding.Rule == ruleName {
      findings = append(findings, finding)
    }
  }
  if len(findings) != len(expectedLines) {
    t.Fatalf("%s: rendered errors = %v, want lines %v; stderr=%s", ruleName, findings, expectedLines, stderr)
  }
  for index, finding := range findings {
    if finding.Line != expectedLines[index] || finding.Severity != SeverityError {
      t.Fatalf("%s: error %d = %v, want line %d", ruleName, index, finding, expectedLines[index])
    }
  }
}
