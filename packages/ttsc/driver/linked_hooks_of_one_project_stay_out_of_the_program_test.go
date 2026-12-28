package driver

import "testing"

// TestLinkedHooksOfOneProjectStayOutOfTheProgram verifies which linked entries
// count as hooks of the whole Program.
//
// A transform that a manifest gives to one project joins that project's emit
// alone. A Program that took it for its own would run it over every source, and
// one that took an entry without a plugin for a hook would give up its trees on
// each edit for nothing.
//
//  1. Describe states with a mutating, a checking and an unregistered entry, and
//     the mutating one owned by a project that is admitted or not.
//  2. Require whether the check mutates, whether trees are kept and whether the
//     emit has a hook.
//  3. Check the state whose only plugin belongs to a project: it does not run.
//
// @evidence contracts/testing.md#behavioral-verification The production state answers for composed entries and plans.
// @evidence contracts/testing.md#independent-expectations Each row's hooks and owner are written beside its answers.
// @evidence contracts/testing.md#distinguishing-cases The same plugin is unowned, owned by an admitted project and owned by one that is not.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over hooks as values. No Program is loaded.
func TestLinkedHooksOfOneProjectStayOutOfTheProgram(t *testing.T) {
  t.Parallel()
  mutating := PluginEntry{Name: "mutating", Plugin: planProgramHook{}}
  checking := PluginEntry{Name: "checking", Plugin: struct {
    planProgramHook
    planCheckHook
  }{}}
  absent := PluginEntry{Name: "absent"}
  owned := func(admitted bool) *linkedTransformProjects {
    return &linkedTransformProjects{Projects: []linkedTransformProject{{}}, Entries: []int{0}, admitted: []bool{admitted}}
  }
  isProgramHook := func(plugin any) bool {
    _, ok := plugin.(ProgramPlugin)
    return ok
  }
  for name, row := range map[string]struct {
    entry                   PluginEntry
    plan                    *linkedTransformProjects
    mutates, keeps, emitted bool
  }{
    "mutating":                    {mutating, nil, true, false, true},
    "checking":                    {checking, nil, false, false, true},
    "absent":                      {absent, nil, false, true, false},
    "owned by a built project":    {mutating, owned(true), false, true, true},
    "owned by a project left out": {mutating, owned(false), false, true, false},
  } {
    state := linkedPluginState{entries: []PluginEntry{row.entry}, transformScopes: row.plan, inputs: newPluginHostInputScopes()}
    if got := state.hasMutatingCheckPlugins(); got != row.mutates {
      t.Errorf("%s: a check mutates the Program: %v", name, got)
    }
    if got := state.keepsASTs(); got != row.keeps {
      t.Errorf("%s: the Program keeps its trees: %v", name, got)
    }
    if got := state.hasBuildHook(isProgramHook); got != row.emitted {
      t.Errorf("%s: the build has a hook: %v", name, got)
    }
  }
  refusing := linkedPluginState{entries: []PluginEntry{absent}, transformScopes: owned(true), inputs: newPluginHostInputScopes()}
  if err := refusing.check(nil); err != nil {
    t.Errorf("the check ran an entry of one project: %v", err)
  }
}
