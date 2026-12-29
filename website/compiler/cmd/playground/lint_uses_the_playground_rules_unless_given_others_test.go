package main

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestLintUsesThePlaygroundRulesUnlessGivenOthers verifies the lint answer of a
// project that declares no plugin.
//
//  1. Require the names that both entries register.
//  2. Lint a clean source and one with a finding, with and without a command.
//  3. Turn the rule off through the caller's own payload.
//  4. Write the rules into an absent directory, release them, and fail to write them.
//     Require that no lint run leaves its rules in the temp directory.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API and the real rule engine lints authored projects.
// @evidence contracts/testing.md#independent-expectations no-var forbids var declarations, and a source without one has no finding; the plugin names are those the Worker sends.
// @evidence contracts/testing.md#distinguishing-cases A finding and a clean source, which also refuses a rule name the engine does not know; the default and a named command; the synthesized and a supplied payload.
// @evidence contracts/testing.md#execution-ownership A native unit; the engine is a library of the test process, and nothing is built or started.
func TestLintUsesThePlaygroundRulesUnlessGivenOthers(t *testing.T) {
  names := []string{}
  for _, plugin := range playgroundPlugins() {
    names = append(names, plugin.Name())
  }
  if want := []string{"@ttsc/lint", "typia"}; !slices.Equal(names, want) {
    t.Fatalf("plugins = %q, want %q", names, want)
  }

  temp := filepath.Join(t.TempDir(), "absent", "tmp")
  separate := []string{"--plugins-json", "[]"}
  if got, release, err := ensureLintConfig(separate, temp); err != nil || !slices.Equal(got, separate) {
    t.Fatalf("a supplied payload became %q, %v", got, err)
  } else {
    release()
  }
  if _, err := os.Stat(temp); !os.IsNotExist(err) {
    t.Fatalf("a supplied payload wrote rules: %v", err)
  }
  _, release, err := ensureLintConfig(nil, temp)
  if err != nil {
    t.Fatal(err)
  }
  count := func() int {
    entries, err := os.ReadDir(temp)
    if err != nil {
      t.Fatal(err)
    }
    return len(entries)
  }
  if count() != 1 {
    t.Fatalf("%d entries hold the rules, want 1", count())
  }
  if release(); count() != 0 {
    t.Fatalf("%d entries survive the run", count())
  }

  clean := project(t, "export const value = 1;\n", "")
  finding := project(t, "export var value = 1;\n", "")
  var stdout, stderr bytes.Buffer
  code := runLint(&host.PluginInvocation{Stdout: &stdout, Stderr: &stderr}, filepath.Join(clean, "tsconfig.json"))
  if code != 2 || stdout.Len() != 0 || !strings.HasPrefix(stderr.String(), "@ttsc/lint: write the playground rules: ") {
    t.Fatalf("rules that cannot be written: status %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
  }
  own := filepath.Join(finding, "own.json")
  if err := os.WriteFile(own, []byte(`{"rules":{"no-var":"off"}}`), 0o644); err != nil {
    t.Fatal(err)
  }
  payload, err := json.Marshal([]map[string]any{{
    "name": "@ttsc/lint", "stage": "check", "config": map[string]any{"configFile": own},
  }})
  if err != nil {
    t.Fatal(err)
  }
  silent := host.Option{Name: "plugins-json", Value: string(payload)}
  written := func() []string {
    entries, err := filepath.Glob(filepath.Join(os.TempDir(), "ttsc-playground-lint-*"))
    if err != nil {
      t.Fatal(err)
    }
    return entries
  }
  before := written()
  for _, command := range []string{"check", ""} {
    for _, row := range []struct {
      root    string
      options []host.Option
      found   bool
    }{
      {clean, nil, false},
      {finding, nil, true},
      {finding, []host.Option{silent}, false},
    } {
      response := request(t, "@ttsc/lint", command, row.root, row.options...)
      if row.found {
        if response.Code == 0 || !strings.Contains(response.Stderr, "no-var") {
          t.Errorf("command %q: %#v, want a no-var finding", command, response)
        }
      } else if response.Code != 0 || response.Stderr != "" {
        t.Errorf("command %q: %#v, want no finding", command, response)
      }
    }
  }
  if after := written(); !slices.Equal(after, before) {
    t.Errorf("a lint run leaves its rules behind: %q, was %q", after, before)
  }
}
