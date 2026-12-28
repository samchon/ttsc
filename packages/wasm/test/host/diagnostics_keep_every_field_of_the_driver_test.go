package host_test

import (
  "path/filepath"
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestDiagnosticsKeepEveryFieldOfTheDriver verifies the one projection that
// every endpoint and plugin uses for a compiler finding.
//
//  1. Convert a located warning and an error of the whole project.
//  2. Compare each whole value, and require an absent file and span to stay
//     absent.
//
// @evidence contracts/testing.md#behavioral-verification Calls NewCompileDiagnostic and compares the complete value, so a lost coordinate, a swapped line and column or a warning reported as an error fails.
// @evidence contracts/testing.md#independent-expectations Every number and text is authored, and CompileDiagnostic documents the slash path, the two categories and the nil file.
// @evidence contracts/testing.md#distinguishing-cases A warning with a file and all coordinates differs from an error with neither.
// @evidence contracts/testing.md#execution-ownership Converts two values in the native test process without a Program.
func TestDiagnosticsKeepEveryFieldOfTheDriver(t *testing.T) {
  start, length := 7, 3
  file := filepath.Join("src", "index.ts")
  slashed := "src/index.ts"
  for _, row := range []struct {
    from driver.Diagnostic
    want host.CompileDiagnostic
  }{
    {
      driver.Diagnostic{File: file, Severity: driver.SeverityWarning, Code: 9001, Start: &start, Length: &length, Line: 2, Column: 5, Message: "careful"},
      host.CompileDiagnostic{File: &slashed, Category: "warning", Code: 9001, Start: &start, Length: &length, Line: 2, Character: 5, MessageText: "careful"},
    },
    {
      driver.Diagnostic{Severity: driver.SeverityError, Code: 2318, Message: "no Array"},
      host.CompileDiagnostic{Category: "error", Code: 2318, MessageText: "no Array"},
    },
  } {
    if got := host.NewCompileDiagnostic(row.from); !reflect.DeepEqual(got, row.want) {
      t.Errorf("%#v became %#v, want %#v", row.from, got, row.want)
    }
  }
}
