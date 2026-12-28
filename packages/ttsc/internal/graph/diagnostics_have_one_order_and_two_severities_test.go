package graph

import (
  "cmp"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDiagnosticsHaveOneOrderAndTwoSeverities verifies every field of a finding
// decides its place, in the documented order, and a warning stays one.
//
// Two findings that compare equal could change places between two runs, and the
// digest of their shard with them.
//
//  1. Compare a finding with one that differs in one field, and with one whose
//     later fields point the other way.
//  2. Convert an error and a warning of the driver.
//
// @evidence contracts/testing.md#behavioral-verification The comparison and the conversion run over literal records.
// @evidence contracts/testing.md#independent-expectations The order is the one the documentation of CompareDiagnostics names.
// @evidence contracts/testing.md#distinguishing-cases Each row raises one field and lowers every later one, so a comparison that skips the field answers the opposite.
// @evidence contracts/testing.md#execution-ownership The functions are called in this process with values of the test. No file or process is involved.
func TestDiagnosticsHaveOneOrderAndTwoSeverities(t *testing.T) {
  base := Diagnostic{File: "b", Line: 5, Column: 5, Code: 5, Category: "m", Message: "m"}
  if CompareDiagnostics(base, base) != 0 {
    t.Error("a finding does not equal itself")
  }
  for _, later := range []Diagnostic{
    {File: "c", Line: 1, Column: 1, Code: 1, Category: "a", Message: "a"},
    {File: "b", Line: 6, Column: 1, Code: 1, Category: "a", Message: "a"},
    {File: "b", Line: 5, Column: 6, Code: 1, Category: "a", Message: "a"},
    {File: "b", Line: 5, Column: 5, Code: 6, Category: "a", Message: "a"},
    {File: "b", Line: 5, Column: 5, Code: 5, Category: "n", Message: "a"},
    {File: "b", Line: 5, Column: 5, Code: 5, Category: "m", Message: "n"},
  } {
    if cmp.Compare(CompareDiagnostics(base, later), 0) != -1 || cmp.Compare(CompareDiagnostics(later, base), 0) != 1 {
      t.Errorf("%+v does not come after %+v", later, base)
    }
  }
  converted := newDiagnostics([]driver.Diagnostic{
    {Line: 1, Severity: driver.SeverityError},
    {Line: 2, Severity: driver.SeverityWarning},
  })
  if len(converted) != 2 || converted[0].Category != "error" || converted[1].Category != "warning" {
    t.Errorf("converted to %+v, want an error and a warning", converted)
  }
}
