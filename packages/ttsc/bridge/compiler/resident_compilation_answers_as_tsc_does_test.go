package compiler_test

import (
  "fmt"
  "maps"
  "math/rand/v2"
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationAnswersAsTscDoes verifies a resident compile prints,
// returns and writes after every edit what a new tsc process does, and parses
// and checks only what the edit reaches (samchon/ttsc#2601).
//
//  1. Compile a project, then move it one step at a time: a body, a signature, a
//     syntax error, an import, a new and a deleted file, a declaration that
//     cannot be written, an option, a wrong option, nothing.
//  2. Before each compile copy the disk and run upstream's own command on the
//     copy. Require one status, one output and equal files, but for what
//     ResidentCompilation says its build information has otherwise. The files
//     the last load named are those tsc lists.
//     For the steps in place require how many files were parsed and checked.
//  3. Take further steps at random over the same files, and rest the host after
//     every other one.
//  4. Repeat under each kind of build: emitting, checking only, incremental with
//     and without declarations, composite, without outputs after an error, with
//     a coloured report, and without a check, as a watch emits what @ttsc/lint
//     has checked.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation runs whole histories on a disk it also writes to; status, text, files and counts are its own answers.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine, the function its executable calls, is the oracle for each step. The counts are the edited files and their importers, read off the sources.
// @evidence contracts/testing.md#distinguishing-cases In-place and structural edits, broken and repaired files, eight kinds of build and a random order separate a stale result, a missed output and a load where an update would do.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationAnswersAsTscDoes(t *testing.T) {
  type step struct {
    name string
    // edits holds the variant each file takes; -1 deletes the file.
    edits map[string]int
    // options replaces the config's own options.
    options string
    loaded  bool
    // parsed and checked are not required when negative.
    parsed, checked int
  }
  steps := []step{
    {name: "nothing", parsed: 0, checked: 0},
    {name: "body", edits: map[string]int{"src/value.ts": 1}, parsed: 1, checked: 1},
    {name: "signature", edits: map[string]int{"src/value.ts": 2}, parsed: 1, checked: 3},
    {name: "syntax", edits: map[string]int{"src/value.ts": 3}, parsed: 1, checked: -1},
    {name: "repaired", edits: map[string]int{"src/value.ts": 0}, parsed: 1, checked: -1},
    {name: "two files", edits: map[string]int{"src/value.ts": 1, "src/other.ts": 2}, parsed: 2, checked: 2},
    // The declaration stays, so only tsc lists the importers for a check.
    {name: "syntax alone", edits: map[string]int{"src/value.ts": 3}, parsed: 1, checked: -1},
    {name: "syntax repaired", edits: map[string]int{"src/value.ts": 1}, parsed: 1, checked: -1},
    {name: "import", edits: map[string]int{"src/reader.ts": 1, "src/other.ts": 0}, loaded: true, parsed: 2, checked: -1},
    {name: "global", edits: map[string]int{"src/globals.d.ts": 1}, parsed: 1, checked: -1},
    {name: "created", edits: map[string]int{"src/added.ts": 1}, loaded: true, parsed: 1, checked: 1},
    {name: "deleted", edits: map[string]int{"src/added.ts": -1}, loaded: true, parsed: 0, checked: 0},
    {name: "declaration", edits: map[string]int{"src/other.ts": 3}, parsed: 1, checked: -1},
    {name: "option", options: `"strict":false,"removeComments":true`, loaded: true, parsed: 0, checked: -1},
    {name: "config error", options: `"strict":true,"noSuchOption":1`, loaded: true, parsed: 0, checked: -1},
    {name: "config repaired", options: `"strict":true`, loaded: true, parsed: 0, checked: -1},
  }
  for _, c := range []struct {
    name string
    args []string
    // kept are options that stay whatever a step replaces.
    kept string
  }{
    {name: "emit", args: []string{"--noEmit", "false"}},
    {name: "no emit", args: []string{"--noEmit"}},
    {name: "incremental", kept: `,"incremental":true`},
    {name: "no declarations", kept: `,"incremental":true,"declaration":false`},
    {name: "composite", kept: `,"composite":true`},
    {name: "no emit on error", args: []string{"--noEmitOnError"}},
    {name: "pretty", args: []string{"--pretty"}},
    {name: "unchecked", args: []string{"--noCheck"}},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      project := newResidentProject(t, c.args)
      project.configure(`"strict":true` + c.kept)
      for name, variants := range residentSources {
        if variants[0] != "" {
          project.disk.write("/project/"+name, variants[0])
        }
      }
      first := project.compile("first", ResidentChange{})
      if !first.Loaded || first.Parsed != len(first.ProgramFiles) {
        t.Fatalf("the first compile loads the Program: %+v", first)
      }
      for _, s := range steps {
        change := ResidentChange{Complete: true}
        for name, variant := range s.edits {
          change.Paths = append(change.Paths, project.edit(name, variant))
        }
        if s.options != "" {
          change.Paths = append(change.Paths, project.configure(s.options+c.kept))
        }
        result := project.compile(s.name, change)
        if result.Loaded != s.loaded || result.Parsed != s.parsed {
          t.Errorf("%s: loaded=%v parsed=%d, want %v and %d", s.name, result.Loaded, result.Parsed, s.loaded, s.parsed)
        }
        checked := s.checked
        if slices.Contains(c.args, "--noCheck") {
          checked = 0
        }
        if checked >= 0 && result.Checked != checked {
          t.Errorf("%s: checked %d files, want %d", s.name, result.Checked, checked)
        }
      }
      names := slices.Sorted(maps.Keys(residentSources))
      random := rand.New(rand.NewPCG(1, uint64(len(c.name))))
      for index := range 25 {
        change := ResidentChange{Complete: random.IntN(5) != 0}
        for range 1 + random.IntN(3) {
          name := names[random.IntN(len(names))]
          change.Paths = append(change.Paths, project.edit(name, random.IntN(len(residentSources[name])+1)-1))
        }
        project.compile(fmt.Sprintf("random %d", index), change)
        if index%2 != 0 {
          project.host.Rest()
        }
      }
    })
  }
}
