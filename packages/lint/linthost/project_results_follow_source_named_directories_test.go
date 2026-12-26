package linthost

import (
  "os"
  "path/filepath"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProjectResultsFollowSourceNamedDirectories verifies that a complete
// report can name the parent of a rule read or workspace boundary (#3238).
//
//  1. Record a rule input and an absent workspace marker under chart.js.
//  2. Report an unrelated source in that directory.
//  3. Create the marker and change the input, reporting only chart.js.
//
// @evidence contracts/testing.md#behavioral-verification The resident state applies the same change report to its project results and ownership observations.
// @evidence contracts/testing.md#independent-expectations A sibling cannot affect a direct read. Replacing its parent can change both the file and workspace marker.
// @evidence contracts/testing.md#distinguishing-cases The ordinary edit preserves both answers. A directory with the same extension withdraws both.
// @evidence contracts/testing.md#execution-ownership One trace and a temporary project exercise the decision without a running watcher or external tools.
func TestProjectResultsFollowSourceNamedDirectories(t *testing.T) {
  runBesideOthers(t)
  dir := filepath.Join(t.TempDir(), "chart.js")
  input, sibling := filepath.Join(dir, "input.ts"), filepath.Join(dir, "sibling.ts")
  marker := filepath.Join(dir, "pnpm-workspace.yaml")
  writeFile(t, input, "first")
  writeFile(t, sibling, "ordinary")
  trace := publicrule.NewProjectInputTrace(nil)
  if _, err := trace.ReadFile(input); err != nil {
    t.Fatal(err)
  }
  inputs := newConsultedWorkspaceInputs(nil)
  if _, err := inputs.Stat(marker); !os.IsNotExist(err) {
    t.Fatalf("initial marker: %v", err)
  }
  result := &projectResult{trace: trace}
  state := LoadedProgramCheckState{
    ownership:      workspaceOwnership{workspace: &workspaceProjects{}, inputs: inputs},
    projectResults: projectResults{byName: map[string]*projectResult{"example": result}},
  }
  state.followChanges(true, []string{sibling})
  if result.unconfirmed || state.ownership.inputs != inputs {
    t.Fatal("an independent source withdrew a result")
  }
  writeFile(t, input, "next")
  writeFile(t, marker, "packages: []")
  state.followChanges(true, []string{dir})
  if !result.unconfirmed || state.ownership.inputs != nil || trace.Stands(nil) {
    t.Fatal("ignored a source-named directory")
  }
}
