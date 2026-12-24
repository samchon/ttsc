package driver

import (
  "encoding/json"
  "errors"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// The hook sets a linked registration can implement. A case composes them, so
// each registration has exactly the hooks its name lists.
type (
  planEmitHook       struct{}
  planPreambleHook   struct{}
  planProgramHook    struct{}
  planCheckHook      struct{}
  planDiagnosticHook struct{}
  planProjectionHook struct{}
)

func (planEmitHook) EmitTransform(PluginContext) (PluginTransform, error)        { return nil, nil }
func (planPreambleHook) SourcePreamble(PluginContext) (string, error)            { return "", nil }
func (planProgramHook) ApplyProgram(*Program, PluginContext) error               { return nil }
func (planCheckHook) CheckProgram(*Program, PluginContext) error                 { return nil }
func (planDiagnosticHook) CheckDiagnostics(*Program, PluginContext) []Diagnostic { return nil }
func (planProjectionHook) SourceTransform(PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  return nil, nil
}

// TestLinkedTransformPlanSelectsHooksAndOwners verifies which linked hooks a
// Program runs per file, which it projects from kept trees, and which project
// owns each source.
//
// A plan that is read wrongly runs a sibling's hook over the whole Program, or
// writes a source with another project's transforms, and neither fails a build.
//
//  1. Reject every plan that cannot name an entry, a project or a path.
//  2. Decide per entry whether it runs and whether its project owns it.
//  3. Select the projecting transforms among mixed registrations.
//  4. Assign sources to chains and reject what the plan does not cover.
//
// @evidence contracts/testing.md#behavioral-verification Reads authored plan files through the loader and asserts each rejection, each entry's decision, the projecting positions and the owner of every source in a loaded Program.
// @evidence contracts/testing.md#independent-expectations The plan protocol and the hook sets written beside each case define the expectations.
// @evidence contracts/testing.md#distinguishing-cases Each rejection differs from the valid plan in one field, and each registration differs from a per-file one in one hook or stage.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary project; it restores the registry and starts no process.
func TestLinkedTransformPlanSelectsHooksAndOwners(t *testing.T) {
  registry := pluginRegistry
  t.Cleanup(func() { pluginRegistry = registry })
  emit := planEmitHook{}
  preambled := struct {
    planEmitHook
    planPreambleHook
  }{}
  programmed := struct {
    planEmitHook
    planProgramHook
  }{}
  projecting := struct {
    planProgramHook
    planCheckHook
    planProjectionHook
  }{}

  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  project := func(name string) map[string]any {
    directory := filepath.Join(root, name)
    return map[string]any{"cwd": directory, "tsconfig": filepath.Join(directory, "tsconfig.json"), "sources": []string{}}
  }
  load := func(entries []PluginEntry, plan any) (*linkedTransformProjects, error) {
    t.Helper()
    text, raw := plan.(string)
    if !raw {
      encoded, err := json.Marshal(plan)
      if err != nil {
        t.Fatal(err)
      }
      text = string(encoded)
    }
    t.Setenv(linkedTransformProjectsEnv, write("plan.json", text))
    return loadLinkedTransformProjects(entries)
  }
  transform := PluginEntry{Name: "hook", Stage: "transform"}

  // 1. What a plan must name.
  pluginRegistry = []any{emit}
  t.Setenv(linkedTransformProjectsEnv, "")
  if plan, err := loadLinkedTransformProjects([]PluginEntry{transform}); plan != nil || err != nil {
    t.Fatalf("an absent plan: %+v %v", plan, err)
  }
  for file, want := range map[string]string{
    "plan.json":                         "must name an absolute plan path",
    filepath.Join(root, "missing.json"): "read file transform plan",
  } {
    t.Setenv(linkedTransformProjectsEnv, file)
    if _, err := loadLinkedTransformProjects([]PluginEntry{transform}); err == nil || !strings.Contains(err.Error(), want) {
      t.Fatalf("%s: %v, want %q", file, err, want)
    }
  }
  if _, err := load([]PluginEntry{transform}, "{"); err == nil || !strings.Contains(err.Error(), "invalid "+linkedTransformProjectsEnv) {
    t.Fatalf("malformed plan: %v", err)
  }
  for _, invalid := range []struct {
    field string
    value any
    want  string
  }{
    {"entries", []int{}, "projects must match linked entries"},
    {"entries", []int{0, 0}, "projects must match linked entries"},
    {"entries", []int{1}, "unknown file transform project"},
    {"entries", []int{-2}, "unknown file transform project"},
    {"registrations", []int{}, "registrations must match linked entries"},
    {"registrations", []int{0, 0}, "registrations must match linked entries"},
    {"registrations", []int{1}, "no linked plugin registered"},
    {"default", 1, "default names an unknown project"},
    {"default", -1, "default names an unknown project"},
    {"projects", []any{map[string]any{"cwd": "app", "tsconfig": filepath.Join(root, "tsconfig.json")}}, "needs absolute config"},
    {"projects", []any{map[string]any{"cwd": root, "tsconfig": "tsconfig.json"}}, "needs absolute config"},
  } {
    plan := map[string]any{"projects": []any{project("app")}, "entries": []int{0}}
    if _, err := load([]PluginEntry{transform}, plan); err != nil {
      t.Fatalf("the valid plan: %v", err)
    }
    plan[invalid.field] = invalid.value
    if _, err := load([]PluginEntry{transform}, plan); err == nil || !strings.Contains(err.Error(), invalid.want) {
      t.Fatalf("%s=%v: %v, want %q", invalid.field, invalid.value, err, invalid.want)
    }
  }

  // 2. Which entries run. Project 0 is the default; 1 and 2 are siblings.
  type decision struct{ runs, owned bool }
  pluginRegistry = []any{emit, preambled, programmed}
  for _, selection := range []struct {
    name          string
    entries       []int
    registrations []int
    checked       bool
    want          []decision
  }{
    {"per-file siblings", []int{0, 1, 2, -1}, []int{0, 0, 0, 0}, false, []decision{{true, false}, {true, true}, {true, true}, {true, false}}},
    {"a sibling's preamble turns only that sibling off", []int{1, 1, 2}, []int{1, 0, 0}, false, []decision{{false, true}, {false, true}, {true, true}}},
    {"a sibling's Program hook turns only that sibling off", []int{1, 2}, []int{2, 0}, false, []decision{{false, true}, {true, true}}},
    {"a sibling's check turns only that sibling off", []int{1}, []int{0}, true, []decision{{false, true}}},
    {"the default's Program hook turns every sibling off", []int{0, 1}, []int{2, 0}, false, []decision{{true, false}, {false, true}}},
    {"an unrestricted preamble turns every sibling off", []int{-1, 1}, []int{1, 0}, false, []decision{{true, false}, {false, true}}},
  } {
    entries := make([]PluginEntry, len(selection.entries))
    for index := range entries {
      entries[index] = transform
      if selection.checked {
        entries[index].Stage = "check"
      }
    }
    plan, err := load(entries, map[string]any{
      "projects": []any{project("app"), project("one"), project("two")}, "default": 0,
      "entries": selection.entries, "registrations": selection.registrations,
    })
    if err != nil {
      t.Fatalf("%s: %v", selection.name, err)
    }
    for index, want := range selection.want {
      if runs, owned := plan.hooks(index); (decision{runs, owned}) != want {
        t.Fatalf("%s: entry %d runs=%v owned=%v, want %+v", selection.name, index, runs, owned, want)
      }
    }
  }
  if runs, owned := (*linkedTransformProjects)(nil).hooks(3); !runs || owned {
    t.Fatalf("without a plan: runs=%v owned=%v", runs, owned)
  }

  // 3. Which transforms project from trees the Program keeps.
  for _, selection := range []struct {
    name   string
    stage  string
    plugin any
    want   []int
  }{
    {"a checking preamble", "check", planPreambleHook{}, []int{1}},
    {"a check that does not mutate", "check", struct {
      planProgramHook
      planCheckHook
    }{}, []int{1}},
    {"a diagnostic check", "check", struct {
      planProgramHook
      planDiagnosticHook
    }{}, []int{1}},
    {"a check without a Program hook", "check", emit, []int{1}},
    {"a mutating check", "check", planProgramHook{}, nil},
    {"a transforming preamble", "transform", planPreambleHook{}, []int{1}},
    {"a transforming preamble that mutates", "transform", struct {
      planPreambleHook
      planProgramHook
    }{}, nil},
    {"an emit transform", "transform", emit, nil},
    {"another projection", "transform", projecting, []int{0, 1}},
    {"an unknown stage", "bundle", emit, nil},
  } {
    pluginRegistry = []any{selection.plugin, projecting}
    state := linkedPluginState{entries: []PluginEntry{{Stage: selection.stage}, {Stage: "transform"}}}
    var got []int
    for _, slot := range state.sourceTransforms() {
      got = append(got, slot.index)
    }
    if !reflect.DeepEqual(got, selection.want) {
      t.Fatalf("beside %s: projecting %v, want %v", selection.name, got, selection.want)
    }
    pluginRegistry = pluginRegistry[:1]
    if transforms := state.sourceTransforms(); transforms != nil {
      t.Fatalf("beside %s: projected without a registration: %v", selection.name, transforms)
    }
  }
  pluginRegistry = []any{projecting}
  alone := linkedPluginState{entries: []PluginEntry{transform}}
  if len(alone.sourceTransforms()) != 1 {
    t.Fatal("a lone projection was refused")
  }
  alone.transformScopes = &linkedTransformProjects{Entries: []int{-1}}
  if alone.sourceTransforms() != nil {
    t.Fatal("a per-file plan kept projecting the Program")
  }
  if transforms := (linkedPluginState{entries: []PluginEntry{{Stage: "check"}}}).sourceTransforms(); transforms != nil {
    t.Fatalf("a check alone projected: %v", transforms)
  }

  // 4. Which project owns each source.
  pluginRegistry = nil
  t.Setenv(linkedTransformProjectsEnv, "")
  t.Setenv(LinkedPluginsEnv, "")
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[]},"files":["app.ts","one.ts","two.ts"]}`)
  app, one, two := write("app.ts", "export const app = 0;\n"), write("one.ts", "export const one = 1;\n"), write("two.ts", "export const two = 2;\n")
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer func() {
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  }()
  base := 0
  for _, assignment := range []struct {
    name     string
    fallback *int
    admitted []bool
    inactive bool
    sources  [][]string
    want     map[string]int
    refusal  string
  }{
    {"each sibling owns its own", nil, []bool{true, true, true}, false, [][]string{{}, {one, one}, {two}}, map[string]int{one: 2, two: 3}, ""},
    {"a source outside the Program needs no chain", nil, []bool{true, true, true}, false, [][]string{{}, {filepath.Join(root, "gone.ts")}, {two}}, map[string]int{two: 3}, ""},
    {"the default project claims nothing by itself", &base, []bool{true, true, true}, false, [][]string{{app}, {one}, {}}, map[string]int{one: 2}, ""},
    {"a project kept off falls back to the default", &base, []bool{true, false, true}, false, [][]string{{}, {one}, {two}}, map[string]int{one: 1, two: 3}, ""},
    {"an inactive plan claims nothing", &base, []bool{true, true, true}, true, [][]string{{}, {one}, {two}}, map[string]int{}, ""},
    {"two projects claim one source", nil, []bool{true, true, true}, false, [][]string{{}, {one}, {one}}, nil, "belongs to multiple file transform projects"},
    {"a relative source", nil, []bool{true, true, true}, false, [][]string{{}, {"one.ts"}, {}}, nil, "source is not absolute"},
  } {
    plan := &linkedTransformProjects{Default: assignment.fallback, admitted: assignment.admitted, inactive: assignment.inactive}
    for _, sources := range assignment.sources {
      plan.Projects = append(plan.Projects, linkedTransformProject{Sources: sources})
    }
    owners, fallback, err := plan.sourceProjects(program)
    if assignment.refusal != "" {
      if err == nil || !strings.Contains(err.Error(), assignment.refusal) {
        t.Fatalf("%s: %v", assignment.name, err)
      }
      continue
    }
    wantFallback := 0
    if assignment.fallback != nil {
      wantFallback = *assignment.fallback + 1
    }
    if err != nil || fallback != wantFallback || len(owners) != len(assignment.want) {
      t.Fatalf("%s: owners=%d fallback=%d err=%v", assignment.name, len(owners), fallback, err)
    }
    for file, chain := range assignment.want {
      if got := owners[program.SourceFile(file)]; got != chain {
        t.Fatalf("%s: %s has chain %d, want %d", assignment.name, file, got, chain)
      }
    }
  }

  owned := map[*shimast.SourceFile]int{program.SourceFile(one): 2}
  files := []*shimast.SourceFile{program.SourceFile(app), program.SourceFile(one)}
  uncovered := &linkedTransformProjects{Default: &base, Unowned: []string{two}}
  if err := uncovered.validateCoverage(program, owned, files); !errors.Is(err, ErrLinkedTransformPlanIncomplete) || !strings.Contains(err.Error(), "app.ts") {
    t.Fatalf("an unclassified source was accepted: %v", err)
  }
  covered := &linkedTransformProjects{Default: &base, Unowned: []string{app, one}}
  if err := covered.validateCoverage(program, owned, files); err != nil {
    t.Fatal(err)
  }
  if owned[program.SourceFile(app)] != 1 || owned[program.SourceFile(one)] != 2 {
    t.Fatalf("an unowned source took a claimed chain: %v", owned)
  }
}
