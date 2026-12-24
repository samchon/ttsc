package compiler_test

import (
  "fmt"
  "maps"
  "math/rand/v2"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationLeavesItsStateToTheNextProcess verifies a compilation
// that takes over another one's state answers for the disk as it is now, and
// that a state which does not describe the outputs is not left at all
// (samchon/ttsc#2893).
//
// While the host is away nobody records what changes, and the state says of
// every output that it was written. A mistake shows as a stale report or as an
// output that stays old until its source is edited again.
//
//  1. Under each kind of build, leave and take over: nothing is checked and no
//     output is written. Leave, edit a body and take over: one file is checked.
//     Then edit, create and delete files and change options at random, every
//     other time while the host is away.
//  2. Leave with an error that stops the emit, and with a declaration that cannot
//     be written. Repair the source while the host is away: the outputs follow.
//  3. Ask to leave before the first compile, after a refused output, after refused
//     build information and with a config that is gone: the host stays.
//  4. Turn `incremental` on, and rename a file in letter case alone, while the
//     host is away.
//  5. Take over a cut state and one of another compiler, with the outputs deleted:
//     every file is checked and written.
//
// @evidence contracts/testing.md#behavioral-verification One ResidentCompilation's Leave feeds another's Resume; answers, files, counts and writes of the second are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle for every compile. It starts from nothing where the project keeps no build information.
// @evidence contracts/testing.md#distinguishing-cases Eight kinds of build, edits before and during the absence, unwritten outputs of four causes and unreadable states separate a lost change, a claimed output and a state taken on trust.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationLeavesItsStateToTheNextProcess(t *testing.T) {
  leave := func(t *testing.T, project *residentProject) string {
    t.Helper()
    left, leaves := project.host.Leave()
    if !leaves {
      t.Fatal("the host has to stay")
    }
    project.host = NewResidentCompilation(project.options)
    project.host.Resume(left)
    return left
  }
  written := func(project *residentProject) []string {
    return slices.DeleteFunc(slices.Clone(project.disk.asked), func(act string) bool {
      return !strings.HasPrefix(act, "write ") || strings.HasSuffix(act, ".tsbuildinfo")
    })
  }
  for _, c := range []struct {
    name string
    args []string
    // kept are options that stay whatever a step replaces.
    kept string
  }{
    {name: "emit", args: []string{"--noEmit", "false"}},
    {name: "no emit", args: []string{"--noEmit"}},
    {name: "no declarations", kept: `,"declaration":false`},
    {name: "no emit on error", args: []string{"--noEmitOnError"}},
    {name: "unchecked", args: []string{"--noCheck"}},
    {name: "incremental", kept: `,"incremental":true`},
    {name: "incremental without declarations", kept: `,"incremental":true,"declaration":false`},
    {name: "composite", kept: `,"composite":true`},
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
      project.compile("first", ResidentChange{})
      left := leave(t, project)
      if own := strings.Contains(c.kept, "incremental") || strings.Contains(c.kept, "composite"); own != (left == "") {
        t.Errorf("a project that keeps build information=%v left %q", own, left)
      }
      still := project.compile("nothing", ResidentChange{})
      if !still.Loaded || still.Checked != 0 || len(written(project)) != 0 {
        t.Errorf("loaded=%v, checked %d files and wrote %v although nothing changed", still.Loaded, still.Checked, written(project))
      }
      state := leave(t, project)
      project.edit("src/value.ts", 1)
      want := 1
      if slices.Contains(c.args, "--noCheck") {
        want = 0
      }
      // tsc's own file has no signature of a source without a declaration, so
      // the importers count too.
      if body := project.compile("body", ResidentChange{}); state != "" && body.Checked != want {
        t.Errorf("checked %d files after the edit of a body, want %d", body.Checked, want)
      }
      names := slices.Sorted(maps.Keys(residentSources))
      random := rand.New(rand.NewPCG(2, uint64(len(c.name))))
      for index := range 40 {
        change := ResidentChange{Complete: true}
        if index%2 != 0 {
          leave(t, project)
        }
        for range 1 + random.IntN(3) {
          name := names[random.IntN(len(names))]
          change.Paths = append(change.Paths, project.edit(name, random.IntN(len(residentSources[name])+1)-1))
        }
        if random.IntN(6) == 0 {
          change.Paths = append(change.Paths, project.configure(fmt.Sprintf(`"strict":%v,"removeComments":%v`, random.IntN(2) == 0, random.IntN(2) == 0)+c.kept))
        }
        project.compile(fmt.Sprintf("random %d", index), change)
      }
    })
  }
  t.Run("unwritten output", func(t *testing.T) {
    const source, script = "/project/src/other.ts", "/project/dist/other.js"
    for _, c := range []struct {
      name, options string
      variant       int
    }{
      {"error", `"strict":true,"noEmitOnError":true`, 2},
      {"declaration", `"strict":true`, 3},
    } {
      project := openResidentProject(t, nil, c.options)
      project.edit("src/other.ts", c.variant)
      if first := project.compile(c.name, ResidentChange{}); first.Status == 0 {
        t.Fatalf("%s: every output was written: %+v", c.name, first)
      }
      leave(t, project)
      project.compile(c.name+" stays", ResidentChange{})
      leave(t, project)
      project.disk.write(source, "export const other = 5;\n")
      project.compile(c.name+" repaired", ResidentChange{})
      if text := project.disk.files[script].text; !strings.Contains(text, "5") {
        t.Errorf("%s: the repaired source left %q", c.name, text)
      }
    }
  })
  t.Run("stays", func(t *testing.T) {
    stays := func(project *residentProject, why string) {
      t.Helper()
      if left, leaves := project.host.Leave(); leaves {
        t.Errorf("%s: left %q", why, left)
      }
    }
    project := openResidentProject(t, nil, `"strict":true`)
    stays(project, "nothing compiled")
    project.compile("first", ResidentChange{})
    project.disk.refused = []string{"/project/dist/value.js"}
    project.compile("refused", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 1)}})
    stays(project, "refused output")
    project.disk.refused = nil
    project.compile("written", ResidentChange{Complete: true})
    leave(t, project)
    project.compile("after the refusal", ResidentChange{})
    config := project.disk.files["/project/tsconfig.json"].text
    delete(project.disk.files, "/project/tsconfig.json")
    if gone := project.host.Compile(ResidentChange{}); !gone.Declined {
      t.Errorf("a config that is gone was compiled: %+v", gone)
    }
    stays(project, "no config")
    project.disk.write("/project/tsconfig.json", config)
    project.compile("config again", ResidentChange{})

    recording := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    recording.compile("first", ResidentChange{})
    recording.disk.refused = []string{recording.buildInformation()}
    recording.compile("unrecorded", ResidentChange{Complete: true, Paths: []string{recording.edit("src/value.ts", 2)}})
    stays(recording, "refused build information")
  })
  t.Run("incremental meanwhile", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    leave(t, project)
    project.configure(`"strict":true,"incremental":true`)
    project.edit("src/value.ts", 2)
    project.compile("turned on", ResidentChange{})
    leave(t, project)
    project.configure(`"strict":true`)
    project.edit("src/value.ts", 0)
    project.compile("turned off", ResidentChange{})
  })
  t.Run("letter case meanwhile", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"declaration":false`)
    project.disk.folds = true
    project.compile("first", ResidentChange{})
    leave(t, project)
    if still := project.compile("nothing", ResidentChange{}); still.Checked != 0 {
      t.Errorf("checked %d files whose names stayed", still.Checked)
    }
    leave(t, project)
    text := project.disk.files["/project/src/value.ts"].text
    delete(project.disk.files, "/project/src/value.ts")
    project.disk.write("/project/src/Value.ts", text)
    project.compile("renamed", ResidentChange{})
  })
  t.Run("unreadable state", func(t *testing.T) {
    for name, spoil := range map[string]func(left string) string{
      "cut":              func(left string) string { return left[:len(left)/2] },
      "another compiler": func(left string) string { return strings.Replace(left, `"version":"`, `"version":"0`, 1) },
    } {
      project := openResidentProject(t, nil, `"strict":true`)
      first := project.compile("first", ResidentChange{})
      left, _ := project.host.Leave()
      if spoil(left) == left {
        t.Fatalf("%s: the state stayed %q", name, left)
      }
      project.host = NewResidentCompilation(project.options)
      project.host.Resume(spoil(left))
      maps.DeleteFunc(project.disk.files, func(file string, _ residentFile) bool {
        return strings.HasPrefix(file, "/project/dist/")
      })
      if again := project.compile(name, ResidentChange{}); again.Checked != first.Checked {
        t.Errorf("%s: checked %d files, want %d", name, again.Checked, first.Checked)
      }
    }
  })
}
