package driver

import (
  "errors"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
)

// orderedHook is a linked plugin whose check and emit transform leave its name.
type orderedHook struct {
  planProgramHook
  name string
  log  *[]string
}

func (hook orderedHook) CheckDiagnostics(*Program, PluginContext) []Diagnostic {
  return []Diagnostic{{Severity: SeverityWarning, Message: hook.name}}
}

func (hook orderedHook) EmitTransform(PluginContext) (PluginTransform, error) {
  return hook.transform, nil
}

func (hook orderedHook) transform(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
  *hook.log = append(*hook.log, hook.name)
  return file
}

// refusingFactory is a linked plugin whose emit transform cannot be made.
type refusingFactory struct{ err error }

func (hook refusingFactory) EmitTransform(PluginContext) (PluginTransform, error) {
  return nil, hook.err
}

// TestLinkedChecksAndChainsKeepTheirOrder verifies which linked hooks answer a
// check and which transforms each project's chain runs, in which order.
//
// Each hook sees what the one before it left. A chain that shares its backing
// array with another project's runs that project's transform instead of its own,
// and a check entry that nothing answers would pass a project nobody checked.
//
//  1. Check with two contributors, a transform and a check entry without a
//     diagnostic hook: the contributors answer in manifest order and the empty
//     entry is an error at its position.
//  2. Check a Program with a source preamble: refused, and no hook runs.
//  3. Build the chains of two projects behind one, two and three host transforms:
//     each chain runs the host's, the common and only its own transforms.
//  4. Prepare the chains of a plugin that refuses, one that has no transform and
//     one that no host registered: an error, an inactive chain, and an error from
//     every hook.
//  5. Ask each check setting about an emitting and a checking project.
//
// @evidence contracts/testing.md#behavioral-verification The production state runs its hooks over a loaded Program and prepares its chains; the returned findings and the transforms each chain calls are observed.
// @evidence contracts/testing.md#independent-expectations The authored manifest order and plan state every message and chain.
// @evidence contracts/testing.md#distinguishing-cases A contributor stands beside a transform and a silent check. Three host transforms leave spare capacity in a grown slice, one and two do not.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one project in memory with its hooks as values.
func TestLinkedChecksAndChainsKeepTheirOrder(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/index.ts", "export const value = 1;\n")
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()

  var log []string
  entry := func(name, stage string) PluginEntry {
    return PluginEntry{Name: name, Stage: stage, Plugin: orderedHook{name: name, log: &log}}
  }
  newState := func(entries ...PluginEntry) linkedPluginState {
    return linkedPluginState{cwd: root, entries: entries, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}
  }

  checks := newState(entry("one", "check"), entry("mutation", "transform"), PluginEntry{Name: "silent", Stage: "check", Plugin: planEmitHook{}}, entry("two", "check"))
  checks.checkDiagnostics = "transform"
  messages := func() []string {
    var out []string
    for _, diagnostic := range checks.diagnostics(program) {
      out = append(out, diagnostic.Message)
    }
    return out
  }
  if got, want := messages(), []string{"one", `driver: linked check "silent" at position 2 has no diagnostic implementation`, "two"}; !slices.Equal(got, want) {
    t.Errorf("the check answered %q, want %q", got, want)
  }
  program.SourcePreamble = "// banner\n"
  if got, want := messages(), []string{"driver: a linked check requires unmodified compiler input text"}; !slices.Equal(got, want) {
    t.Errorf("the check of changed text answered %q, want %q", got, want)
  }
  program.SourcePreamble = ""

  chained := newState(entry("app", "transform"), entry("common", "transform"), entry("lib", "transform"))
  chained.transformScopes = &linkedTransformProjects{
    Projects: []linkedTransformProject{{Cwd: root}, {Cwd: root}},
    Entries:  []int{0, -1, 1},
    admitted: []bool{true, true},
  }
  hosts := []string{"first", "second", "third"}
  for count := 1; count <= len(hosts); count++ {
    var host []PluginTransform
    for _, name := range hosts[:count] {
      host = append(host, orderedHook{name: name, log: &log}.transform)
    }
    transforms, err := chained.emitTransforms(program, host)
    if err != nil {
      t.Fatal(err)
    }
    for chain, linked := range [][]string{{"common"}, {"app", "common"}, {"common", "lib"}} {
      log = nil
      for _, transform := range transforms.chains[chain] {
        transform(nil, nil)
      }
      if want := slices.Concat(hosts[:count], linked); !slices.Equal(log, want) {
        t.Errorf("chain %d behind %d host transforms ran %q, want %q", chain, count, log, want)
      }
    }
  }

  refused := errors.New("refused")
  refusing := newState(PluginEntry{Name: "refusing", Stage: "transform", Plugin: refusingFactory{refused}})
  if _, err := refusing.emitTransforms(program, nil); !errors.Is(err, refused) {
    t.Errorf("a refused emit transform answered %v", err)
  }
  empty := newState(PluginEntry{Name: "empty", Stage: "transform", Plugin: planEmitHook{}})
  if transforms, err := empty.emitTransforms(program, nil); err != nil || transforms.active || len(transforms.chains[0]) != 0 {
    t.Errorf("a plugin without an emit transform left %+v, %v", transforms, err)
  }

  // No test registers this many plugins.
  missing := newState(slices.Repeat([]PluginEntry{entry("linked", "transform")}, 64)...)
  missing.entries = append(missing.entries, PluginEntry{Name: "missing", Stage: "transform"})
  _, preambleErr := missing.sourcePreamble()
  _, emitErr := missing.emitTransforms(program, nil)
  for hook, err := range map[string]error{"preamble": preambleErr, "apply": missing.apply(program), "check": missing.check(program), "emit": emitErr} {
    if err == nil || !strings.Contains(err.Error(), "linked plugin entry 64 was requested") {
      t.Errorf("%s of an unregistered plugin answered %v", hook, err)
    }
  }

  for setting, want := range map[string][2]bool{"": {false, false}, "1": {false, true}, "transform": {true, true}} {
    state := linkedPluginState{checkDiagnostics: setting}
    if got := [2]bool{state.checksDiagnostics(false), state.checksDiagnostics(true)}; got != want {
      t.Errorf("check setting %q runs for an emitting and a checking project: %v, want %v", setting, got, want)
    }
  }
}
