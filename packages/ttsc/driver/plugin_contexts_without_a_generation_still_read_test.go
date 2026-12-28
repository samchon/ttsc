package driver

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestPluginContextsWithoutAGenerationStillRead verifies a plugin context that
// no loaded generation made, and a linked state without its ledgers.
//
// A plugin is an ordinary Go value, so its author calls a hook with a context
// written by hand. The hook must read the process environment and its reports
// must go nowhere, or the plugin cannot be tested without a project.
//
//  1. Report everything through a zero context, and read a variable that is set,
//     one that is not, and names no environment can hold.
//  2. Report a malformed proof to a context with a single callback: the file is
//     named without a proof, once per report.
//  3. Declare a file through a full context by an unusable name: only the usable
//     one is recorded.
//  4. Ask a state without ledgers for its inputs, environment and scopes.
//
// @evidence contracts/testing.md#behavioral-verification The exported context methods and the state's own accessors run over missing callbacks and ledgers.
// @evidence contracts/testing.md#independent-expectations The variable is set by this test. A report without a receiver has no effect, and a malformed proof still names its file.
// @evidence contracts/testing.md#distinguishing-cases A zero context, one with a single callback and a complete one receive the same calls.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. It sets one variable for its own duration and reads no file.
func TestPluginContextsWithoutAGenerationStillRead(t *testing.T) {
  const variable = "TTSC_TEST_CONTEXT_WITHOUT_GENERATION"
  t.Setenv(variable, "value")
  root := t.TempDir()
  file := filepath.Join(root, "rules.json")
  digest, malformed := strings.Repeat("a", 64), "not a digest"

  report := func(ctx PluginContext) {
    ctx.ReportHostInput(file)
    ctx.ReportHostInputHash(file, &digest)
    ctx.ReportHostInputRealpath(file, &file)
    ctx.ReportFileDependency(file, file)
    ctx.ReportFileDependenciesComplete(file)
    ctx.ReportDependenciesComplete()
  }
  zero := PluginContext{Cwd: root}
  report(zero)
  var ledger *pluginHostInputScopes
  for name, read := range map[string]func(string) (string, bool){"zero context": zero.Env, "no ledger": ledger.readEnvironment} {
    if value, ok := read(variable); !ok || value != "value" {
      t.Errorf("%s: the variable is %q, %v", name, value, ok)
    }
    if value, ok := read(variable + "_UNSET"); ok || value != "" {
      t.Errorf("%s: an unset variable is %q", name, value)
    }
  }
  for _, name := range []string{"", "A=B", "A\x00B"} {
    if value, ok := zero.Env(name); ok || value != "" {
      t.Errorf("the name %q has the value %q", name, value)
    }
  }

  // This context cannot withdraw a proof, so it receives the file's name.
  var named []string
  partial := PluginContext{
    Cwd:                     root,
    reportHostInput:         func(name string) { named = append(named, name) },
    reportHostInputHash:     func(string, *string) { t.Error("a malformed hash was accepted") },
    reportHostInputRealpath: func(string, *string) { t.Error("a relative physical path was accepted") },
    reportFileDependency:    func(string, string) { t.Error("a dependency without a name was accepted") },
  }
  partial.ReportHostInputHash("rules.json", &malformed)
  partial.ReportHostInputRealpath("rules.json", &malformed)
  if !slices.Equal(named, []string{file, file}) {
    t.Errorf("the malformed proofs named %q, want %q twice", named, file)
  }
  partial.ReportFileDependency("index.ts", " ")

  state := linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}
  declared := state.contextAt(0, PluginEntry{})
  declared.ReportFileDependency(" ", "types.ts")
  declared.ReportFileDependenciesComplete(" ")
  if state.declarations.lookup(0).namesFiles() {
    t.Error("a blank name was recorded")
  }
  declared.ReportFileDependenciesComplete("index.ts")
  if !state.declarations.lookup(0).declaresComplete("index.ts") {
    t.Error("the named file was not recorded")
  }

  bare := linkedPluginState{cwd: root}
  report(bare.contextAt(0, PluginEntry{}))
  bare.inputs.clearDiagnosticScopes()
  if len(bare.inputs.list())+len(bare.inputs.hashList())+len(bare.inputs.realpathList())+len(bare.inputs.environmentList())+len(bare.inputs.preambleScopes()) != 0 {
    t.Error("a state without a ledger recorded a report")
  }
  if undeclared := bare.declarations.lookup(0); undeclared.namesFiles() || undeclared.coversEveryFile() {
    t.Error("a state without a ledger holds a declaration")
  }
}
