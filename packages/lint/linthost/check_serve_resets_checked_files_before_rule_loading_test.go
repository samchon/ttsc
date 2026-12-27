package linthost

import (
  "path/filepath"
  "testing"
)

// TestCheckServeResetsCheckedFilesBeforeRuleLoading verifies that a failure
// before diagnostics reports no work from the preceding request (#3279).
//
//  1. Check one source and let the client hold the Program's file list.
//  2. Break the lint config. Require zero checks while the Program stays warm.
//  3. Repair the config with a body edit, then repeat without an edit.
//
// @evidence contracts/testing.md#behavioral-verification The resident check reads a real lint config and returns each cycle's diagnostic acknowledgement and telemetry.
// @evidence contracts/testing.md#independent-expectations A failed rule load precedes diagnostics. One changed function body affects its own file and a repeated generation checks no file.
// @evidence contracts/testing.md#distinguishing-cases The failed request follows actual checks, then a real edit requires work again. A repeated response still reports a completed batch.
// @evidence contracts/testing.md#execution-ownership One temporary project and one in-process resident state serve every request.
func TestCheckServeResetsCheckedFilesBeforeRuleLoading(t *testing.T) {
  root := seedLintProject(t, "export function value(): number { return 1; }\n")
  rules := map[string]string{"no-var": "error"}
  seedLintRules(t, root, rules)
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  first := state.cycle(opts, serveCheckRequest{})
  if first.Status != 0 || len(first.ProgramFiles) == 0 || first.Telemetry.CheckedFiles == 0 {
    t.Fatalf("initial check did no work: %+v", first)
  }
  writeFile(t, filepath.Join(root, "lint.config.json"), "{ broken")
  failed := state.cycle(opts, serveCheckRequest{ProgramFilesHeld: true})
  if failed.Status != 2 || failed.TypeScriptDiagnosticsReported || !failed.ProgramFilesUnchanged {
    t.Fatalf("expected a rule load error on a warm Program: %+v", failed)
  }
  if failed.Telemetry.CheckedFiles != 0 {
    t.Errorf("rule load failure reported previously checked files: %d", failed.Telemetry.CheckedFiles)
  }

  seedLintRules(t, root, rules)
  main := filepath.Join(root, "src", "main.ts")
  writeFile(t, main, "export function value(): number { return 2; }\n")
  repaired := state.cycle(opts, serveCheckRequest{Changed: []string{main}, ProgramFilesHeld: true})
  if repaired.Status != 0 || !repaired.TypeScriptDiagnosticsReported || !repaired.ProgramFilesUnchanged || repaired.Telemetry.CheckedFiles != 1 {
    t.Errorf("expected one file checked after repair: %+v", repaired)
  }
  repeated := state.cycle(opts, serveCheckRequest{ProgramFilesHeld: true})
  if repeated.Status != 0 || !repeated.TypeScriptDiagnosticsReported || repeated.Telemetry.CheckedFiles != 0 {
    t.Errorf("expected a complete batch without another check: %+v", repeated)
  }
}
