package linthost

import (
  "slices"
  "testing"
)

// unicornRuleRow is one source with the texts that a rule reports in it, in
// order.
type unicornRuleRow struct {
  rule, source string
  want         []string
}

// assertUnicornRuleRows runs the rule of each row over a file of the given name
// and compares the reported texts.
func assertUnicornRuleRows(t *testing.T, fileName string, rows []unicornRuleRow) {
  t.Helper()
  for _, row := range rows {
    _, _, findings := runRuleFindingsSnapshotFile(t, row.rule, fileName, row.source, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
