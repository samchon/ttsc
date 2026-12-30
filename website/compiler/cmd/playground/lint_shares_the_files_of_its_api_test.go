package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestLintSharesTheFilesOfItsAPI verifies that a lint request loads its project
// over the files earlier requests parsed, because the Worker sends one for every
// pause in typing (samchon/ttsc#2806).
//
//  1. Lint a project, and lint it again after an edit.
//  2. Load the project after each over the files of the same API.
//  3. Require that the load parses nothing, since the lint request left all.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API, and the driver counts what the next Program of that API still has to parse.
// @evidence contracts/testing.md#independent-expectations A Program over files that are all shared parses none; the finding proves that the edited text was linted.
// @evidence contracts/testing.md#distinguishing-cases A plugin that starts from files of its own leaves every file to parse after the first request and the edited one after the second.
// @evidence contracts/testing.md#execution-ownership A native unit; the engine is a library of the test process, and nothing is built or started.
func TestLintSharesTheFilesOfItsAPI(t *testing.T) {
  plugin := &watchedLint{}
  api, err := host.NewAPI(host.Config{Plugins: []host.Plugin{plugin}})
  if err != nil {
    t.Fatal(err)
  }
  root := project(t, "export const value = 1;\n", "")
  for _, row := range []struct {
    source string
    found  bool
  }{
    {"export const value = 1;\n", false},
    {"export var value = 1;\n", true},
  } {
    if err := os.WriteFile(filepath.Join(root, "src", "index.ts"), []byte(row.source), 0o644); err != nil {
      t.Fatal(err)
    }
    response := api.Call("plugin", host.Options{
      {Name: "name", Value: plugin.Name()},
      {Name: "cwd", Value: root},
      {Name: "tsconfig", Value: "tsconfig.json"},
    })
    if found := strings.Contains(response.Stderr, "no-var"); found != row.found {
      t.Fatalf("%q: %#v, want a finding = %v", row.source, response, row.found)
    }
    prog, _, err := plugin.files.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{CountParses: true, ReadOnly: true})
    if err != nil {
      t.Fatal(err)
    }
    if parsed := prog.ParsedFiles(); parsed != 0 {
      t.Errorf("%q: the lint request left %d files to parse, want none", row.source, parsed)
    }
    _ = prog.Close()
  }
}

// watchedLint is the lint plugin with the files its API gave it.
type watchedLint struct {
  lintPlugin
  files *host.ParsedFiles
}

func (plugin *watchedLint) Run(invocation *host.PluginInvocation) int {
  plugin.files = invocation.Files
  return plugin.lintPlugin.Run(invocation)
}
