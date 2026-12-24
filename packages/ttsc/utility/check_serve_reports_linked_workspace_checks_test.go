package utility

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestCheckServeReportsLinkedWorkspaceChecks verifies that linked diagnostics
// and workspace delegation come from the same resident check.
//
//  1. Check a project with a linked workspace report and a warning.
//  2. Remove its observed manifest and send the external edit.
//  3. Require new observations and a failing status from the same Program.
//  4. Edit the source with a complete and an incomplete request, and require the
//     linked check to learn the path and whether the request named every change.
//
// @evidence contracts/testing.md#behavioral-verification The native check handler runs the real linked diagnostics and sends the checker-owned workspace report before and after an external update.
// @evidence contracts/testing.md#independent-expectations The fixture's authored external dependency controls the probe's warnings, errors and delegation. Load counts come from the protocol's requirement that external edits keep the Program.
// @evidence contracts/testing.md#distinguishing-cases A warning leaves the initial delegated cycle successful. Removing one external path clears the old delegation without reloading the Program, and the error reply still observes that missing path.
// @evidence contracts/testing.md#execution-ownership The Go utility test process registers the workspace probe at its fixed manifest position. The test owns its temporary project and drives request lines through one checkServeState.
func TestCheckServeReportsLinkedWorkspaceChecks(t *testing.T) {
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "1")
  root := writeCheckServeProject(t, "export const value = 1;\n")
  input := filepath.Join(root, "pnpm-workspace.yaml")
  config := filepath.Join(root, "tsconfig.json")
  peer := filepath.Join(root, "peer", "tsconfig.json")
  writeCheckServeFile(t, input, "packages: [peer]\n")
  writeCheckServeFile(t, peer, "{}\n")
  args := []string{"--cwd", root, "--tsconfig", config, "--plugins-json", `[{"name":"workspace","stage":"check"}]`}
  base, ok := parseHostOptions("check-serve", args, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{base: base}
  defer state.close()

  first := serveCheckLine(t, state, checkServeRequest{})
  if first.Status != 0 || !first.TypeScriptDiagnosticsReported ||
    !strings.Contains(first.Stderr, "probe: workspace present") ||
    first.WorkspaceOwner != config || !slices.Equal(first.WorkspaceConfigs, []string{peer}) ||
    first.WorkspaceInputs[input] != "file" || first.Telemetry.ProgramLoads != 1 {
    t.Fatalf("first cycle = %#v", first)
  }

  if err := os.Remove(input); err != nil {
    t.Fatal(err)
  }
  changed := serveCheckLine(t, state, checkServeRequest{Changed: []string{input}, External: []string{input}})
  if changed.Status != 2 || !changed.TypeScriptDiagnosticsReported ||
    !strings.Contains(changed.Stderr, "probe: workspace removed") ||
    changed.WorkspaceOwner != "" || len(changed.WorkspaceConfigs) != 0 ||
    changed.WorkspaceInputs[input] != "missing" || !changed.Telemetry.Reused ||
    changed.Telemetry.ProgramLoads != 1 || changed.Telemetry.ProgramUpdates != 0 {
    t.Fatalf("changed cycle = %#v", changed)
  }

  source := filepath.Join(root, "src", "main.ts")
  for text, complete := range map[string]bool{"export const value = 2;\n": true, "export const value = 33;\n": false} {
    checkServeReported = nil
    writeCheckServeFile(t, source, text)
    answer := serveCheckLine(t, state, checkServeRequest{Changed: []string{source}, Complete: complete})
    if !answer.Telemetry.Reused || len(checkServeReported) != 1 ||
      !slices.Equal(checkServeReported[0].changed, []string{source}) || checkServeReported[0].complete != complete {
      t.Errorf("complete=%t: the linked check was told %+v, answer %#v", complete, checkServeReported, answer)
    }
  }
}
