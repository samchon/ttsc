package driver

import (
  "encoding/json"
  "os"
  "path/filepath"
  "reflect"
  "testing"
)

// TestCheckObservationsStateWhatACheckRead verifies the document a check host
// leaves for the launcher, which keeps a check's result while these inputs hold.
//
// A launcher that misses an incomplete observation keeps a stale result, and one
// that reads two reports as a single delegation checks the wrong projects.
//
//  1. Write the document of no Program, of one whose hooks were observed in full
//     and of one with an incomplete observation.
//  2. Add the workspace reports of three checks and require their union.
//  3. Refuse a relative path and an absent folder, and leave no file behind.
//
// @evidence contracts/testing.md#behavioral-verification The production writer publishes each document, which is read back from its file.
// @evidence contracts/testing.md#independent-expectations The launcher's message states empty lists rather than null, and completeness only when it is false; the reports are authored.
// @evidence contracts/testing.md#distinguishing-cases A failed load with a recovery graph, a complete and an incomplete Program, a repeated and a new configuration, an owner without configurations, and an input reported twice differ.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that writes small documents into its own temporary folder.
func TestCheckObservationsStateWhatACheckRead(t *testing.T) {
  t.Parallel()
  folder := t.TempDir()
  complete := &Program{plugins: linkedPluginState{inputs: newPluginHostInputScopes()}}
  complete.addLinkedWorkspaceChecks("unused", nil, map[string]string{"a": "file"})
  complete.addLinkedWorkspaceChecks("first", []string{"one", "two", "one"}, map[string]string{"b": "missing"})
  complete.addLinkedWorkspaceChecks("second", []string{"two", "three"}, map[string]string{"a": "missing"})
  incomplete := &Program{plugins: linkedPluginState{inputs: newPluginHostInputScopes()}}
  incomplete.plugins.inputs.newScope(diagnosticHook).markObservationIncomplete()
  recovery := &TransformGraph{Edges: map[string][]string{}, Globals: []string{}, Configs: []string{"tsconfig.json"}}
  empty := func(members map[string]any) map[string]any {
    members["hostInputs"], members["hostInputHashes"], members["hostInputRealpaths"] = []any{}, map[string]any{}, map[string]any{}
    return members
  }
  for _, c := range []struct {
    name     string
    program  *Program
    recovery *TransformGraph
    want     map[string]any
  }{
    {"no Program", nil, nil, empty(map[string]any{"observationsComplete": false})},
    {"failed load", nil, recovery, empty(map[string]any{
      "observationsComplete": false,
      "graph":                map[string]any{"edges": map[string]any{}, "globals": []any{}, "configs": []any{"tsconfig.json"}, "useCaseSensitiveFileNames": false},
    })},
    {"complete", complete, recovery, empty(map[string]any{
      "workspaceOwner":   "first",
      "workspaceConfigs": []any{"one", "two", "three"},
      "workspaceInputs":  map[string]any{"a": "missing", "b": "missing"},
    })},
    {"incomplete", incomplete, nil, empty(map[string]any{"observationsComplete": false})},
  } {
    file := filepath.Join(folder, c.name+".json")
    if err := WriteCheckRecoveryObservationsJSON(file, c.program, c.recovery); err != nil {
      t.Errorf("%s: %v", c.name, err)
      continue
    }
    text, err := os.ReadFile(file)
    if err != nil {
      t.Fatal(err)
    }
    var got map[string]any
    if err := json.Unmarshal(text, &got); err != nil {
      t.Fatalf("%s: %v in %s", c.name, err, text)
    }
    if !reflect.DeepEqual(got, c.want) {
      t.Errorf("%s: %s, want %v", c.name, text, c.want)
    }
  }
  for _, file := range []string{"relative.json", filepath.Join(folder, "absent", "check.json")} {
    if err := WriteCheckObservationsJSON(file, complete); err == nil {
      t.Errorf("%s was accepted", file)
    }
  }
  if err := os.Mkdir(filepath.Join(folder, "taken"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := WriteCheckObservationsJSON(filepath.Join(folder, "taken"), complete); err == nil {
    t.Error("a document replaced a folder")
  }
  entries, err := os.ReadDir(folder)
  if err != nil || len(entries) != 5 {
    t.Errorf("the folder holds %v (%v), want the four documents and the folder", entries, err)
  }
  if _, err := os.Lstat("relative.json"); !os.IsNotExist(err) {
    t.Errorf("a refused path was written: %v", err)
  }
}
