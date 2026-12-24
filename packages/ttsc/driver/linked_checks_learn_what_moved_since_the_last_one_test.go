package driver

import (
  "maps"
  "slices"
  "strings"
  "testing"
  "weak"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// movedCheck is a linked check that notes what it can learn about the change
// since its last call. An answer it cannot trust is noted as "unknown".
type movedCheck struct {
  root         string
  last, before weak.Pointer[shimcompiler.Program]
  notes        []string
}

func (check *movedCheck) CheckDiagnostics(program *Program, _ PluginContext) []Diagnostic {
  changed, complete := program.ReportedChanges()
  names := make([]string, 0, len(changed)+1)
  for _, path := range changed {
    names = append(names, strings.TrimPrefix(path, check.root+"/"))
  }
  if !complete {
    names = append(names, "unknown")
  }
  check.notes = []string{strings.Join(names, " "), check.moved(program, check.last), check.moved(program, check.before)}
  check.before, check.last = check.last, weak.Make(program.TSProgram)
  return nil
}

func (check *movedCheck) moved(program *Program, base weak.Pointer[shimcompiler.Program]) string {
  moved, known := program.MovedDeclarations(base)
  if !known {
    return "unknown"
  }
  var names []string
  for _, path := range slices.Sorted(maps.Keys(moved)) {
    names = append(names, strings.TrimPrefix(string(path), check.root+"/"))
  }
  return strings.Join(names, " ")
}

// TestLinkedChecksLearnWhatMovedSinceTheLastOne verifies what a linked check is
// told about the paths and declarations that changed since it last ran.
//
// A check keeps its answers for every file these two reports leave out. A
// partial report taken for a complete one, or a comparison with another
// generation than the check saw, keeps an answer the change made false.
//
//  1. Check a project, then edit it: a declaration that stays, one that changes,
//     a syntax error that comes and goes, and a global that changes.
//  2. Before each check report no path, all of them, or a part of them.
//  3. Require the reported paths once each, complete only after complete reports,
//     and the moved declarations against the last check and the one before it.
//  4. Ask again without a change: the check does not run and nothing is reported.
//
// @evidence contracts/testing.md#behavioral-verification A linked check inside Program.Diagnostics reads ReportedChanges and MovedDeclarations over successive generations of a real Session.
// @evidence contracts/testing.md#independent-expectations The authored edits decide which declarations differ, and the reports the test makes decide which paths are complete.
// @evidence contracts/testing.md#distinguishing-cases No report, a partial one before and after a complete one, and a complete one after a partial period; a kept, a changed and a global declaration; the last generation, the one before it, and one whose check stopped at a syntax error.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project with one Session the test closes and its hook as a value.
func TestLinkedChecksLearnWhatMovedSinceTheLastOne(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  const text, number = "export interface Foo {\n  a: string;\n}\n", "export interface Foo {\n  a: number;\n}\n"
  const consumer = "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n"
  write("tsconfig.json", memoryConfig)
  write("src/provider.ts", text)
  write("src/consumer.ts", consumer)
  write("src/other.ts", "export const other: number = 1;\n")
  write("src/globals.ts", "var shared: number = 1;\n")

  check := &movedCheck{root: root}
  session := openResidentSession(t, root, LoadProgramOptions{
    ForceNoEmit: true, IncrementalDiagnostics: true,
    LinkedPlugins: &[]PluginEntry{{Name: "moved", Stage: "check", Plugin: check}},
  })
  defer session.Close()
  session.Program().plugins.checkDiagnostics = "1"

  type report struct {
    file     string
    complete bool
  }
  for _, step := range []struct {
    name, file, text string
    reports          []report
    // want holds the reported paths and the declarations moved since the last
    // check and since the one before it.
    want [3]string
  }{
    {name: "first check", want: [3]string{"unknown", "unknown", "unknown"}},
    {"declaration stays", "src/provider.ts", "\n\n" + text, []report{{"src/provider.ts", true}}, [3]string{"src/provider.ts", "", "unknown"}},
    {"declaration changes, partial report last", "src/provider.ts", number, []report{{"src/provider.ts", true}, {"src/other.ts", false}}, [3]string{"src/provider.ts src/other.ts unknown", "src/provider.ts", "unknown"}},
    {"declaration returns, no report", "src/provider.ts", text, nil, [3]string{"unknown", "src/provider.ts", "unknown"}},
    {"partial report first", "src/provider.ts", number, []report{{"src/other.ts", false}, {"src/provider.ts", true}}, [3]string{"src/other.ts src/provider.ts unknown", "src/provider.ts", "unknown"}},
    {"complete after a partial period", "src/consumer.ts", "\n" + consumer, []report{{"src/consumer.ts", true}}, [3]string{"src/consumer.ts", "", "unknown"}},
    {"syntax error", "src/other.ts", "export const other: number = ;\n", []report{{"src/other.ts", true}}, [3]string{"src/other.ts", "unknown", "unknown"}},
    {"syntax error ends", "src/other.ts", "export const other: number = 2;\n", []report{{"src/other.ts", true}}, [3]string{"src/other.ts", "unknown", ""}},
    {"global changes", "src/globals.ts", "var shared: string = \"1\";\n", []report{{"src/globals.ts", true}}, [3]string{"src/globals.ts", "unknown", "unknown"}},
  } {
    if step.file != "" {
      session.Apply(write(step.file, step.text), step.text)
    }
    for _, report := range step.reports {
      session.Program().ReportChanges([]string{root + "/" + report.file}, report.complete)
    }
    check.notes = nil
    session.Program().Diagnostics()
    if !slices.Equal(check.notes, step.want[:]) {
      t.Errorf("%s: the check learned %q, want %q", step.name, check.notes, step.want)
    }
    check.notes = nil
    session.Program().Diagnostics()
    if changed, complete := session.Program().ReportedChanges(); check.notes != nil || changed != nil || complete {
      t.Errorf("%s: the repeated question ran the check (%q) or left %q reported, complete %v", step.name, check.notes, changed, complete)
    }
  }
}
