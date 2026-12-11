package ttsc_test

import (
  "bytes"
  "encoding/json"
  "fmt"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestUtilityTransformRunsLinkedChecksBeforeApply verifies that a source
// transform borrows one Program for the check and the write-free transform.
//
//  1. Register a transform and a check over a project with ordinary emit options.
//  2. Require a warning to accompany successful output from the checked Program.
//  3. Require an error to suppress both the transform hook and the output.
//
// @evidence contracts/testing.md#behavioral-verification The real utility transform reports the linked diagnostic and passes the exact checked Program pointer to the transform on success. The failing command cannot enter the transform or publish source text.
// @evidence contracts/testing.md#independent-expectations Literal diagnostic severity, source text, and call counts define the two expected outcomes. The check independently inspects the native compiler's NoEmit option to verify that sharing does not override it.
// @evidence contracts/testing.md#distinguishing-cases A warning publishes source text and an error withholds it. Stage counters require the check once per invocation and the transform only after success, in registration order.
// @evidence contracts/testing.md#execution-ownership Calls RunTransformWithIO in the Go test process with a temporary config and captured streams. The linked registry is reset at cleanup.
func TestUtilityTransformRunsLinkedChecksBeforeApply(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "transform")
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export const value = 1;\n")
  state := &utilityTransformCheckState{}
  driver.RegisterPlugin(utilityApplyAfterCheck{state})
  driver.RegisterPlugin(utilityReadLinkedCheck{state})
  for _, fixture := range []struct {
    severity driver.Severity
    category string
    exit     int
    applies  int
  }{
    {driver.SeverityWarning, "warning", 0, 1},
    {driver.SeverityError, "error", 2, 0},
  } {
    t.Run(fixture.category, func(t *testing.T) {
      *state = utilityTransformCheckState{severity: fixture.severity}
      var stdout, stderr bytes.Buffer
      code := utility.RunTransformWithIO([]string{
        "--cwd", root,
        "--plugins-json", `[{"name":"apply","stage":"transform"},{"name":"read","stage":"check"}]`,
      }, &stdout, &stderr)
      var result struct {
        TypeScript  map[string]string `json:"typescript"`
        Diagnostics []struct {
          Category string `json:"category"`
          Code     int32  `json:"code"`
        } `json:"diagnostics"`
      }
      if err := json.Unmarshal(stdout.Bytes(), &result); err != nil {
        t.Fatalf("decode transform output: %v\n%s\n%s", err, &stdout, &stderr)
      }
      if code != fixture.exit || state.checks != 1 || state.applies != fixture.applies || state.noEmit {
        t.Fatalf("unexpected transform exit=%d checks=%d applies=%d noEmit=%v: %s", code, state.checks, state.applies, state.noEmit, &stderr)
      }
      if len(result.Diagnostics) != 1 || result.Diagnostics[0].Category != fixture.category || result.Diagnostics[0].Code != 900001 {
        t.Fatalf("unexpected diagnostics: %#v", result.Diagnostics)
      }
      if (result.TypeScript["index.ts"] == "export const value = 1;\n") != (fixture.exit == 0) || (fixture.exit != 0 && len(result.TypeScript) != 0) {
        t.Fatalf("unexpected transformed text: %#v", result.TypeScript)
      }
    })
  }
}

type utilityTransformCheckState struct {
  severity driver.Severity
  program  *driver.Program
  checks   int
  applies  int
  noEmit   bool
}

type utilityApplyAfterCheck struct{ state *utilityTransformCheckState }

func (plugin utilityApplyAfterCheck) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  plugin.state.applies++
  if prog != plugin.state.program {
    return fmt.Errorf("transform did not receive the checked Program")
  }
  return nil
}

type utilityReadLinkedCheck struct{ state *utilityTransformCheckState }

func (plugin utilityReadLinkedCheck) CheckDiagnostics(prog *driver.Program, _ driver.PluginContext) []driver.Diagnostic {
  plugin.state.checks++
  plugin.state.program = prog
  plugin.state.noEmit = prog.TSProgram.Options().NoEmit.IsTrue()
  return []driver.Diagnostic{{Severity: plugin.state.severity, Code: 900001, Message: "linked check diagnostic"}}
}
