package utility

import (
  "bytes"
  "encoding/json"
  "io"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type printModeCheck struct{ banner string }

func (*printModeCheck) CheckDiagnostics(*driver.Program, driver.PluginContext) []driver.Diagnostic {
  return nil
}

func (p *printModeCheck) SourcePreamble(driver.PluginContext) (string, error) {
  return p.banner, nil
}

// TestTransformServeDistinguishesPrintModes verifies that a difference
// replaces output when the same tree needs another rendering (#3243).
//
//  1. Print a formatted file, check full reuse and fail delivery of its exact text.
//  2. Retry the change, repeat it and return to formatted output.
//  3. Move an authored line into the generated preamble without changing
//     the parsed text. Only the map needs to change.
//
// @evidence contracts/testing.md#behavioral-verification The resident handler loads a check adapter and delivers actual envelopes. A failed writer leaves the client with its last successful generation.
// @evidence contracts/testing.md#independent-expectations Source-only mode returns the authored spaces and no map. Formatted mode removes excess spaces. An injected line is absent from the authored map content.
// @evidence contracts/testing.md#distinguishing-cases Both mode transitions require replacements. A repeat prints nothing and needs no separate pending slice. Changing just the source of the banner distinguishes tree identity from map identity.
// @evidence contracts/testing.md#execution-ownership The in-package handler uses a temporary project, an in-memory adapter and private streams. No command runs.
func TestTransformServeDistinguishesPrintModes(t *testing.T) {
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", "")
  root := t.TempDir()
  source := filepath.Join(root, "main.ts")
  const banner = "// banner\n"
  const body = "export const value =   1;\n"
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true},"files":["main.ts"]}`)
  writeCheckServeFile(t, source, banner+body)
  check := &printModeCheck{}
  state := &transformServeState{linked: []any{check}}
  defer state.close()
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json", "--plugins-json", `[{"name":"check","stage":"check"}]`}
  exact := append(args, "--source-only")
  var generation string
  ask := func(name string, args []string, complete bool, prints int) transformResult {
    t.Helper()
    answer, stderr := askTransformServe(t, state, transformServeRequest{
      Nonce: name, Args: args, Generation: generation, Complete: complete,
    })
    if answer.Status != 0 || answer.Generation == "" || answer.Telemetry == nil {
      t.Fatalf("%s: %+v %s", name, answer, stderr)
    }
    var result transformResult
    if err := json.Unmarshal([]byte(answer.Stdout), &result); err != nil {
      t.Fatal(err)
    }
    if generation != "" && (result.Delta == nil || result.Delta.Base != generation) {
      t.Fatalf("%s: missing difference from %q", name, generation)
    }
    if answer.Telemetry.Prints != prints || len(result.TypeScript) != prints {
      t.Errorf("a mode change omitted the replacement output or repeated a print: %s printed %d and sent %d, want %d", name, answer.Telemetry.Prints, len(result.TypeScript), prints)
    }
    generation = answer.Generation
    return result
  }
  first := ask("formatted", args, false, 1)
  const key = "main.ts"
  if first.TypeScript[key] == "" || first.TypeScript[key] == banner+body || len(first.SourceMaps[key]) == 0 {
    t.Fatalf("expected formatted output with a map: %+v", first)
  }
  sources := []transformOutput{{key: key, file: state.committed[""].SourceFiles()[0]}}
  repeat := &transformRun{base: &state.sessions[""].answer, next: transformAnswer{prints: map[string]printedSource{}}}
  if got := repeat.printSources(sources, 1, func(*transformOutput) {}); len(got) != 0 || repeat.telemetry.Prints != 0 || cap(got) != 0 && &got[:1][0] != &sources[0] {
    t.Error("a full hit repeated a print or allocated a second pending slice")
  }
  failed := transformServeRequest{Args: exact, Generation: generation, Complete: true}
  if status, id, _ := state.transform(failed, refusingWriter{io.ErrClosedPipe}, io.Discard); status != 3 || id != "" {
    t.Fatalf("failed delivery returned %d and %q", status, id)
  }
  raw := ask("source only", exact, true, 1)
  if raw.TypeScript[key] != banner+body || len(raw.SourceMaps) != 0 {
    t.Errorf("source only: %q with %d maps", raw.TypeScript[key], len(raw.SourceMaps))
  }
  ask("unchanged", exact, true, 0)
  again := ask("formatted again", args, true, 1)
  if again.TypeScript[key] != first.TypeScript[key] || !bytes.Equal(again.SourceMaps[key], first.SourceMaps[key]) {
    t.Error("formatting again did not restore the text and map")
  }
  check.banner = banner
  writeCheckServeFile(t, source, body)
  injected := ask("generated banner", args, false, 1)
  var mapped struct {
    SourcesContent []string `json:"sourcesContent"`
  }
  if err := json.Unmarshal(injected.SourceMaps[key], &mapped); err != nil || len(mapped.SourcesContent) != 1 || mapped.SourcesContent[0] != body || injected.TypeScript[key] != first.TypeScript[key] {
    t.Errorf("generated banner: %q with %s", injected.TypeScript[key], injected.SourceMaps[key])
  }
}
