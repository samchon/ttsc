package utility

import (
  "bytes"
  "io"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeKeepsProgramForCheckingProgramPlugin verifies a linked
// ProgramPlugin that implements CheckProgram keeps the resident Program and
// still decides each cycle's outcome (#1864).
//
// CheckProgram promises ApplyProgram's analysis outcome without mutating the
// ASTs, which is what lets `@ttsc/paths` and `@ttsc/strip` stay resident. The
// host calls it on every cycle. Reading the Program's sources inside the hook
// must leave ApplyProgram uncalled.
//
//  1. Select the checking probe, whose ApplyProgram panics, by a one-entry
//     manifest.
//  2. Run a passing cycle, then an edited cycle with the probe failing.
//     Compare each reply with a one-shot check of the same inputs.
//  3. Require one load with an incremental update, the probe's error and a
//     failing status on the second cycle and an explicit no-emit build.
//
// @evidence contracts/testing.md#behavioral-verification Real checkServeState cycles must reuse the Program (one load, one update) while reporting the probe's CheckProgram failure. Cold checks and a no-emit build must give the same status and stderr and fail if they call ApplyProgram.
// @evidence contracts/testing.md#independent-expectations The probe's own error text and the protocol's load/update counts are the oracle.
// @evidence contracts/testing.md#distinguishing-cases Owns a checking ProgramPlugin with a passing and a failing outcome; TestCheckServeReloadsWhenProgramPluginLinked owns a plugin without CheckProgram.
// @evidence contracts/testing.md#execution-ownership A Go unit in the utility package process; check_serve_probes_test.go registers the probes once at fixed positions.
func TestCheckServeKeepsProgramForCheckingProgramPlugin(t *testing.T) {
  checkServeCheckingFailure = false
  t.Cleanup(func() { checkServeCheckingFailure = false })
  root := writeCheckServeProject(t, "export const value = 1;\n")
  source := filepath.Join(root, "src", "main.ts")
  args := []string{"--cwd", root, "--plugins-json", `[{"name":"checking","stage":"transform"}]`}
  base, ok := parseHostOptions(
    "check-serve",
    args,
    nil,
    nil,
  )
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{base: base}
  defer state.close()

  first := serveCheckLine(t, state, checkServeRequest{})
  if first.Status != 0 || first.Telemetry.ProgramLoads != 1 {
    t.Fatalf("first cycle = %#v", first)
  }
  assertColdCheck(t, args, first)
  checkServeCheckingFailure = true
  writeCheckServeFile(t, source, "export const value = 2;\n")
  second := serveCheckLine(t, state, checkServeRequest{Changed: []string{source}})
  if second.Status != 2 || !strings.Contains(second.Stderr, "probe: configured failure") ||
    second.Telemetry.ProgramLoads != 1 || second.Telemetry.ProgramUpdates != 1 ||
    !second.Telemetry.Reused {
    t.Fatalf("second cycle = %#v", second)
  }
  assertColdCheck(t, args, second)
  var buildErrors bytes.Buffer
  status := RunBuildWithIO(append(args, "--noEmit"), io.Discard, &buildErrors)
  if status != second.Status || buildErrors.String() != second.Stderr {
    t.Fatalf("no-emit build = (%d, %q), resident cycle = (%d, %q)", status, buildErrors.String(), second.Status, second.Stderr)
  }
}
