package ttsc_test

import (
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestUtilityTransformRunsLinkedChecksBeforeApply verifies that a transform
// and its linked diagnostic hook share one Program for each command.
//
//  1. Register a transform and a check over a project with ordinary emit options.
//  2. Require a warning to accompany successful output from the checked Program.
//  3. Require an error to suppress both the transform hook and the output.
//  4. Check without emitting and reject a transform after a warning.
//
// @evidence contracts/testing.md#behavioral-verification Both commands pass the diagnostic hook's Program to the transform. A diagnostic error suppresses the transform. A transform check failure retains the earlier warning.
// @evidence contracts/testing.md#independent-expectations Literal severity, source text and call counts define the expected transform outcomes. The no-emit check must report its warning before a transform rejection returns status 2.
// @evidence contracts/testing.md#distinguishing-cases A diagnostic error withholds source output. The check command visits only the read-only hook. Both commands require one diagnostic visit and verify the compiler's NoEmit option.
// @evidence contracts/testing.md#execution-ownership Calls RunTransformWithIO and RunCheckWithIO in the Go test process with a temporary config and captured streams. The linked registry is reset at cleanup.
func TestUtilityTransformRunsLinkedChecksBeforeApply(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "transform")
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export const value = 1;\n")
  state := &utilityTransformCheckState{}
  driver.RegisterPlugin(utilityApplyAfterCheck{state})
  driver.RegisterPlugin(utilityReadLinkedCheck{state})
  args := []string{"--cwd", root, "--plugins-json", `[{"name":"apply","stage":"transform"},{"name":"read","stage":"check"}]`}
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
      code := utility.RunTransformWithIO(args, &stdout, &stderr)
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
      if code != fixture.exit || state.checks != 1 || state.visits != fixture.applies || state.applies != fixture.applies || state.noEmit {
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
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "1")
  for _, want := range []int{0, 2} {
    *state = utilityTransformCheckState{severity: driver.SeverityWarning, reject: want != 0}
    var stderr bytes.Buffer
    status := utility.RunCheckWithIO(args, io.Discard, &stderr)
    if state.checks != 1 || !state.noEmit || state.visits != 1 || state.applies != 0 {
      t.Fatalf("expected one read-only check: state=%+v diagnostics=%s", state, &stderr)
    }
    output := stderr.String()
    const warning = "linked check diagnostic"
    rejection := strings.Index(output, "rejected transform configuration")
    if status != want || strings.Count(output, warning) != 1 ||
      (want == 0 && rejection >= 0) || (want != 0 && rejection <= strings.Index(output, warning)) {
      t.Fatalf("expected status=%d got=%d diagnostics=%s", want, status, output)
    }
  }
}

type utilityTransformCheckState struct {
  severity driver.Severity
  program  *driver.Program
  checks   int
  visits   int
  applies  int
  noEmit   bool
  reject   bool
}

type utilityApplyAfterCheck struct{ state *utilityTransformCheckState }

func (plugin utilityApplyAfterCheck) ApplyProgram(prog *driver.Program, ctx driver.PluginContext) error {
  plugin.state.applies++
  return plugin.CheckProgram(prog, ctx)
}

func (plugin utilityApplyAfterCheck) CheckProgram(prog *driver.Program, _ driver.PluginContext) error {
  plugin.state.visits++
  if prog != plugin.state.program {
    return fmt.Errorf("transform did not receive the checked Program")
  }
  if plugin.state.reject {
    return fmt.Errorf("rejected transform configuration")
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
