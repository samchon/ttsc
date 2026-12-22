package utility

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// serveCheckPanic is a linked check that panics while a test asks for it.
type serveCheckPanic struct {
  failing bool
}

func (*serveCheckPanic) ApplyProgram(*driver.Program, driver.PluginContext) error {
  panic("a resident check must not change trees")
}

func (probe *serveCheckPanic) CheckProgram(*driver.Program, driver.PluginContext) error {
  if probe.failing {
    panic("probe")
  }
  return nil
}

// TestCheckServeSurvivesFailedLoads verifies that a resident check answers as a
// cold one after a request it could not finish, and keeps its parsed files.
//
// A config is broken for as long as someone edits it. The Program dropped for
// that load is the only holder of the parsed files, so losing it with the
// failure made the repaired project parse everything again (samchon/ttsc#2504).
//
//  1. Name a file outside the Program as external: the Program stays.
//  2. Name a changed member as external too: it is still applied as an edit.
//  3. Break the config and ask twice: each answer is the cold one and claims no
//     complete report.
//  4. Repair it: one load that keeps the unchanged source's parsed file and
//     lets the dropped Program go.
//  5. Let the linked check panic: the reply says so and the next request loads.
//
// @evidence contracts/testing.md#behavioral-verification The real check-serve state answers each request over a temporary project, and a cold check answers the same disk.
// @evidence contracts/testing.md#independent-expectations The cold check states each answer; an unchanged source needs no second parse, and a config without a Program has no complete report.
// @evidence contracts/testing.md#distinguishing-cases An external file inside the Program stands beside one outside it, a second failure beside the first, and a panic beside a failed load.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one small temporary project with a linked check as a value.
func TestCheckServeSurvivesFailedLoads(t *testing.T) {
  root := writeCheckServeProject(t, "export const value: number = 1;\n")
  config, main, other := filepath.Join(root, "tsconfig.json"), filepath.Join(root, "src", "main.ts"), filepath.Join(root, "src", "other.ts")
  writeCheckServeFile(t, other, "export const other: number = 1;\n")
  args := []string{"--cwd", root}
  base, ok := parseHostOptions("check-serve", append(args[:2:2], "--plugins-json", `[{"name":"probe","stage":"transform"}]`), nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  probe := &serveCheckPanic{}
  base.noEmit, base.linked = true, []any{probe}
  state := &checkServeState{command: "check-serve", base: base}
  defer state.close()
  ask := func(label string, request checkServeRequest, status, loads, updates int) checkServeResponse {
    t.Helper()
    answer := serveCheckLine(t, state, request)
    if answer.Status != status || answer.Telemetry.ProgramLoads != loads || answer.Telemetry.ProgramUpdates != updates {
      t.Fatalf("%s: %+v, want status %d, %d loads and %d updates", label, answer, status, loads, updates)
    }
    assertColdCheck(t, args, answer)
    return answer
  }

  ask("first", checkServeRequest{}, 0, 1, 0)
  outside := filepath.Join(root, "outside.txt")
  writeCheckServeFile(t, outside, "outside\n")
  ask("an external file", checkServeRequest{Changed: []string{outside}, External: []string{outside}, Complete: true}, 0, 1, 0)
  writeCheckServeFile(t, main, "export const value: number = 'text';\n")
  ask("an external member", checkServeRequest{Changed: []string{main}, External: []string{main}, Complete: true}, 2, 1, 1)

  valid := `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"noEmit":true,"skipLibCheck":true},"include":["src"]}`
  parsed := residentFile(t, state, other)
  writeCheckServeFile(t, config, "{")
  for _, label := range []string{"a broken config", "a config that is still broken"} {
    answer := ask(label, checkServeRequest{Invalidate: true}, 2, 1, 1)
    if answer.TypeScriptDiagnosticsReported || len(answer.ProgramFiles) != 0 || answer.Stderr == "" {
      t.Errorf("%s: %+v", label, answer)
    }
    if state.session != nil || state.retired == nil {
      t.Fatalf("%s: resident=%t, retired=%t", label, state.session != nil, state.retired != nil)
    }
  }
  writeCheckServeFile(t, config, valid)
  repaired := ask("a repaired config", checkServeRequest{Invalidate: true}, 2, 2, 1)
  if !repaired.TypeScriptDiagnosticsReported || residentFile(t, state, other) != parsed {
    t.Error("the repaired project parsed an unchanged source again")
  }
  if state.retired != nil {
    t.Error("the dropped Program outlived the load that succeeded")
  }

  writeCheckServeFile(t, main, "export const value: number = 2;\n")
  probe.failing = true
  failed := serveCheckLine(t, state, checkServeRequest{Changed: []string{main}, Complete: true})
  if failed.Status != 2 || failed.Stderr != "ttsc utility check-serve: request panicked: probe\n" ||
    failed.TypeScriptDiagnosticsReported || state.session != nil || state.retired != nil {
    t.Errorf("a panic answered %+v", failed)
  }
  probe.failing = false
  ask("after a panic", checkServeRequest{Complete: true}, 0, 3, 2)
}
