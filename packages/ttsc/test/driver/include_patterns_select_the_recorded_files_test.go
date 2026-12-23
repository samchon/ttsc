package driver_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestIncludePatternsSelectTheRecordedFiles holds the pinned compiler to the
// selections the watch's directory reader is tested against.
//
// The reader restates which directories the compiler's include matcher enters.
// A compiler that changed its mind would leave both sides of the TypeScript
// unit `test_compiler_include_directories_enter_what_the_compiler_expands` in
// agreement and wrong.
//
//  1. Lay out the recorded sources.
//  2. Load each recorded project and require exactly its selected root files.
//
// @evidence contracts/testing.md#behavioral-verification The compiler library parses each project over real files, and its root names are compared.
// @evidence contracts/testing.md#independent-expectations The selections are literals recorded beside the layout.
// @evidence contracts/testing.md#distinguishing-cases Hidden, package, excluded and same-named nested directories, literals behind a wildcard, and a preset whose members a null resets.
// @evidence contracts/testing.md#execution-ownership One in-process Go unit over an owned temporary project.
func TestIncludePatternsSelectTheRecordedFiles(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  text, err := os.ReadFile(filepath.Join("..", "fixtures", "unit", "include-expansion.json"))
  if err != nil {
    t.Fatal(err)
  }
  var recorded struct {
    Files    []string
    Projects []struct {
      Name     string
      Preset   json.RawMessage
      Config   json.RawMessage
      Selected []string
    }
  }
  if err := json.Unmarshal(text, &recorded); err != nil {
    t.Fatal(err)
  }
  if len(recorded.Projects) == 0 {
    t.Fatal("no recorded project")
  }
  root := t.TempDir()
  for _, file := range recorded.Files {
    writeProjectFile(t, root, file, "export {};\n")
  }
  for _, project := range recorded.Projects {
    if project.Preset != nil {
      writeProjectFile(t, root, "presets/base.json", string(project.Preset))
    }
    writeProjectFile(t, root, "tsconfig.json", string(project.Config))
    prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{TsgoArgs: []string{"--noLib", "true"}})
    if err != nil || prog == nil || len(diags) != 0 {
      t.Fatalf("%s: %v %#v", project.Name, err, diags)
    }
    selected := []string{}
    for _, file := range prog.ParsedConfig.FileNames() {
      name, err := filepath.Rel(root, filepath.FromSlash(string(file)))
      if err != nil {
        t.Fatal(err)
      }
      selected = append(selected, filepath.ToSlash(name))
    }
    prog.Close()
    slices.Sort(selected)
    if !slices.Equal(selected, project.Selected) {
      t.Errorf("%s: selected %v, want %v", project.Name, selected, project.Selected)
    }
  }
}
