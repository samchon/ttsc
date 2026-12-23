package compiler_test

import (
  "context"
  "encoding/json"
  "fmt"
  "io/fs"
  "maps"
  "math/rand/v2"
  "path"
  "regexp"
  "runtime"
  "slices"
  "strings"
  "sync"
  "sync/atomic"
  "testing"
  "time"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/execute"
  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  "github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// residentLibrary declares the global types a checker requires. The default
// libraries would be nearly all that each of the many compiles below parses.
const residentLibrary = `interface Array<T> { length: number; [index: number]: T }
interface Boolean {}
interface Function {}
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments {}
interface Number {}
interface Object {}
interface RegExp {}
interface String {}
`

// residentSources are the files the histories edit, with the texts each can
// hold. The first text is what the project starts with, and an empty one leaves
// the file out.
var residentSources = map[string][]string{
  "src/value.ts": {
    "export const value: number = 1;\n",
    "export const value: number = 2;\n",
    "export const value: string = \"a\";\n",
    "export const value: number = ;\n",
  },
  "src/reader.ts": {
    "import { value } from \"./value\";\nexport const read: number = value;\n",
    "import { value } from \"./value\";\nimport { other } from \"./other\";\nexport const read: number = value + other;\n",
    "export const read = 1;\n",
  },
  "src/other.ts": {
    "export const other = 1;\n",
    "// Moved.\n\nexport const other = 1;\n",
    "export const other: number = \"other\";\n",
    // Its declaration cannot be written, which only the declaration stage tells.
    "export const other = 1;\nexport const hidden = class { private field = 1; };\n",
  },
  "src/barrel.ts": {
    "export * from \"./value\";\n",
    "export * from \"./other\";\n",
  },
  "src/added.ts": {
    "",
    "import { value } from \"./barrel\";\nexport const added: number = value;\n",
  },
  "src/globals.d.ts": {
    "declare const shared: number;\n",
    "declare const shared: string;\n",
  },
  "src/uses.ts": {
    "export const uses: number = shared;\n",
  },
}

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
//  3. For the steps in place require how many files were parsed and checked.
//  4. Take further steps at random over the same files, and rest the host after
//     every other one.
//  5. Repeat under each kind of build: emitting, checking only, incremental with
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

// TestResidentCompilationFollowsWhatOthersWrote verifies the resident compile
// starts over from the disk where somebody else moved what its state describes,
// and declines what is not an ordinary build.
//
//  1. Delete the project's build information, and let another tsc build an edit
//     first. After each, the resident answer and files equal a new process's.
//  2. Edit and delete the output of a referenced project, which the Program
//     reads, and edit a config the project extends.
//  3. Delete an output: it stays away until its source changes. Refuse outputs
//     of a source once (samchon/ttsc#2764, samchon/ttsc#2867): the answer
//     reports them, the others are written, and the next compile writes the
//     refused ones, whether nothing, another source, the host or that source
//     changed. Where tsc ends the process instead, the answer is stated here.
//     Emit without a refusal: files, reports, build information and operations
//     on the disk are those of upstream's own emit.
//     Refused build information is written by the next compile too.
//  4. Rename a file in letter case alone on a disk that ignores case: the answer
//     has the new spelling.
//     Move a parameter that a caller's report points at, and delete the target
//     of a barrel: the reports follow, as in a build that finds no build
//     information. Start from what tsc recorded on such a disk: nothing is
//     checked. Change an internal member while another file is broken: its
//     user is checked after the repair. Edit a file that reports a missing
//     global type: the emit records that report, and nothing is written again.
//     Ask for statistics: the lines are those of tsc, but for the config that an
//     update does not read. Turn `incremental` on and off between two compiles.
//  5. Edit in place and load again: the previous Program is garbage afterwards.
//     Rest the host: the Program that was checked is garbage too, nothing is
//     asked of the disk, its changes stay compared, and the next compile answers
//     as before. Change a declaration: the table of importers that the
//     comparison followed is dropped, and made again when it is asked for.
//  6. Name an edited file as somebody else's input: the Program does not move,
//     unless the file is a manifest.
//     Leave an edit untold in an incomplete change: it is found. Edit a file
//     again right after a compile read it: the next compile answers for that.
//  7. Edit a config, a package.json and a JSX pragma of files in the Program:
//     each moves more than its own text.
//  8. Give commands that print, trace or name no config. Each is declined and
//     writes nothing, and a broken config does not end the host.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation meets a disk that moved without it; its answers, files and refusals are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle. Where it panics on a refused output, the answer is the message a plain tsc prints for the authored refusals. The declined commands are those whose effect is no build.
// @evidence contracts/testing.md#distinguishing-cases Deleted and foreign build information, a referenced output, a foreign input and each declined command differ in who moved what.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationFollowsWhatOthersWrote(t *testing.T) {
  open := func(t *testing.T, args []string, options string) *residentProject {
    project := newResidentProject(t, args)
    project.configure(options)
    for _, name := range []string{"src/value.ts", "src/reader.ts", "src/other.ts"} {
      project.edit(name, 0)
    }
    return project
  }
  t.Run("build information", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"incremental":true`)
    project.compile("first", ResidentChange{})
    delete(project.disk.files, project.buildInformation())
    project.compile("deleted", ResidentChange{Complete: true})
    changed := project.edit("src/value.ts", 2)
    project.tsc(project.disk, project.options.Args)
    project.compile("built by another", ResidentChange{Complete: true, Paths: []string{changed}})
    project.compile("edited after it", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 0)}})
  })
  t.Run("reference", func(t *testing.T) {
    project := newResidentProject(t, nil)
    project.disk.write("/upstream/tsconfig.json", `{"compilerOptions":{"composite":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"]}`)
    project.disk.write("/upstream/src/index.ts", "export const up: number = 1;\n")
    declaration := "/upstream/dist/index.d.ts"
    project.disk.write(declaration, "export declare const up: number;\n")
    project.disk.write("/project/src/index.ts", "import { up } from \"../../upstream/src/index\";\nexport const down: number = up;\n")
    project.disk.write("/project/tsconfig.json", `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"],"references":[{"path":"../upstream"}]}`)
    project.compile("first", ResidentChange{})
    project.disk.write(declaration, "export declare const up: string;\n")
    broken := project.compile("another type", ResidentChange{Complete: true, Paths: []string{declaration}})
    if broken.Status == 0 {
      t.Errorf("the referenced type did not reach the project: %+v", broken)
    }
    // A referenced project that failed to build may have written nothing.
    delete(project.disk.files, declaration)
    project.compile("no output", ResidentChange{Complete: true, Paths: []string{declaration}})
  })
  t.Run("extended config", func(t *testing.T) {
    project := newResidentProject(t, nil)
    base := "/project/base.json"
    project.disk.write(base, `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"}}`)
    project.disk.write("/project/tsconfig.json", `{"extends":"./base.json","include":["src"]}`)
    project.edit("src/value.ts", 0)
    project.compile("first", ResidentChange{})
    project.disk.write(base, `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"other","declaration":true}}`)
    if moved := project.compile("changed", ResidentChange{Complete: true, Paths: []string{base}}); !moved.Loaded {
      t.Errorf("the extended config was not read again: %+v", moved)
    }
  })
  t.Run("deleted output", func(t *testing.T) {
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    output := "/project/dist/other.js"
    delete(project.disk.files, output)
    // As with tsc --watch, only its source brings it back.
    if result := project.host.Compile(ResidentChange{Complete: true}); result.Declined {
      t.Errorf("nothing changed: %+v", result)
    }
    if _, ok := project.disk.files[output]; ok {
      t.Error("an unchanged source was written again")
    }
    project.compile("its source changed", ResidentChange{Complete: true, Paths: []string{project.edit("src/other.ts", 1)}})
  })
  t.Run("refused output", func(t *testing.T) {
    const source, script, declaration = "/project/src/other.ts", "/project/dist/other.js", "/project/dist/other.d.ts"
    writes := func(project *residentProject) int {
      count := 0
      for _, act := range project.disk.asked {
        if strings.HasPrefix(act, "write ") && strings.HasSuffix(act, ".tsbuildinfo") {
          count++
        }
      }
      return count
    }
    const text = "export const other: number = 2;\n"
    for _, c := range []struct {
      options string
      // text is what the source holds when its outputs are refused.
      text    string
      refused []string
      // reported are the outputs the answer names, in its order. They are stated
      // where tsc cannot be asked: its incremental emit ends the process when it
      // writes a declaration after another output of the same source was refused.
      reported []string
    }{
      {`"strict":true`, text, []string{script, declaration}, nil},
      {`"strict":true,"declaration":false`, text, []string{script}, nil},
      {`"strict":true,"noEmitOnError":true`, text, []string{script}, nil},
      {`"strict":true,"composite":true`, text, []string{declaration}, nil},
      // No declaration follows the script, and the error of its own is reported
      // beside the refusal.
      {`"strict":true,"incremental":true`, residentSources["src/other.ts"][3], []string{script}, nil},
      {`"strict":true,"incremental":true`, text, []string{script}, []string{script}},
      {`"strict":true,"composite":true`, text, []string{script, declaration}, []string{declaration, script}},
      // A refused map is reported by the name of the output it belongs to.
      {`"strict":true,"incremental":true,"sourceMap":true,"declarationMap":true`, text, []string{script + ".map", declaration + ".map"}, []string{declaration, script}},
    } {
      options := fmt.Sprintf("%s without %v", c.options, c.refused)
      for _, next := range []struct {
        name string
        move func(project *residentProject) []string
      }{
        {"nothing", func(*residentProject) []string { return nil }},
        {"another source", func(p *residentProject) []string { return []string{p.edit("src/value.ts", 1)} }},
        {"another host", func(p *residentProject) []string {
          p.host = NewResidentCompilation(p.options)
          return nil
        }},
        // The declaration stays the text that could not be written.
        {"its source", func(p *residentProject) []string {
          p.disk.write(source, "export const other: number = 1;\n")
          return []string{source}
        }},
      } {
        project := open(t, nil, c.options)
        project.compile("first", ResidentChange{})
        project.disk.refused = c.refused
        project.disk.write(source, c.text)
        change := ResidentChange{Complete: true, Paths: []string{source}}
        if c.reported == nil {
          if refused := project.compile("refused", change); !strings.Contains(refused.Output, "TS5033") {
            t.Fatalf("the write was not refused: %q", refused.Output)
          }
        } else {
          want := ""
          for _, output := range c.reported {
            want += "error TS5033: Could not write file '" + output + "': " + fs.ErrPermission.Error() + ".\n"
          }
          before := maps.Clone(project.disk.files)
          project.disk.asked = nil
          refused := project.host.Compile(change)
          if refused.Declined || refused.Status != 2 || refused.Output != want {
            t.Errorf("%s: %+v, want status 2 and %q", options, refused, want)
          }
          for _, output := range []string{script, declaration} {
            if wrote := project.disk.files[output].text != before[output].text; wrote == slices.Contains(c.refused, output) {
              t.Errorf("%s: %s written=%v", options, output, wrote)
            }
          }
          if count := writes(project); count != 1 {
            t.Errorf("%s: build information was written %d times", options, count)
          }
        }
        // It would claim an output that is not there.
        for name, file := range project.disk.files {
          if strings.HasSuffix(name, ".tsbuildinfo") && file.text != "" {
            t.Errorf("%s: build information stayed %q", options, file.text)
          }
        }
        // tsc keeps the report and the old output while it has build information.
        project.disk.refused, project.forgets = nil, true
        project.compile(options+", then "+next.name, ResidentChange{Complete: true, Paths: next.move(project)})
        project.compile(options+", settled after "+next.name, ResidentChange{Complete: true})
        // Starting over ends with the compile that wrote the output.
        if index := slices.IndexFunc(project.disk.asked, func(act string) bool { return strings.HasPrefix(act, "write ") }); index >= 0 {
          t.Errorf("%s, settled after %s: %s again", options, next.name, project.disk.asked[index])
        }
      }
    }
    // tsc records the refusals it survives. Its next build repeats the report,
    // and a resident compile writes the output.
    for _, c := range []struct{ options, refused string }{
      {`"strict":true,"incremental":true,"declaration":false`, script},
      {`"strict":true,"composite":true`, declaration},
    } {
      project := open(t, nil, c.options)
      project.tsc(project.disk, project.options.Args)
      project.disk.refused = []string{c.refused}
      project.disk.write(source, text)
      project.tsc(project.disk, project.options.Args)
      if information := project.disk.files[project.buildInformation()].text; !strings.Contains(information, "emitDiagnosticsPerFile") {
        t.Fatalf("tsc records no refusal: %q", information)
      }
      project.disk.refused, project.forgets = nil, true
      project.compile(c.options+", recorded by tsc", ResidentChange{})
      project.compile(c.options+", settled after tsc", ResidentChange{Complete: true})
    }
    // A host that emits its own Program, as a plugin's build does, takes the
    // same way.
    project := open(t, nil, `"strict":true,"incremental":true`)
    project.compile("first", ResidentChange{})
    project.disk.refused = []string{script}
    result := EmitFreshWithBuildInfo(context.Background(), project.program(), EmitOptions{}, nil)
    if len(result.Diagnostics) != 1 || result.Diagnostics[0].Code() != 5033 {
      t.Errorf("a fresh emit reports %v", result.Diagnostics)
    }
    if information := project.disk.files[project.buildInformation()].text; information != "" {
      t.Errorf("a fresh emit records %q", information)
    }
    var emitted []string
    for _, name := range result.EmittedFiles {
      emitted = append(emitted, name.AsString())
    }
    slices.Sort(emitted)
    want := []string{declaration}
    for _, name := range []string{"reader", "value"} {
      want = append(want, "/project/dist/"+name+".js", "/project/dist/"+name+".d.ts")
    }
    slices.Sort(want)
    if !slices.Equal(emitted, want) {
      t.Errorf("a fresh emit names %v, want %v", emitted, want)
    }
  })
  t.Run("ordinary output", func(t *testing.T) {
    // Without a refusal the emit is upstream's own: the same files, reports and
    // build information, and the same operations on the disk.
    upstream := func(program *Program) *EmitResult {
      return incremental.NewProgram(program, nil, incremental.CreateHost(program.Host()), time.Now, false).Emit(context.Background(), EmitOptions{})
    }
    own := func(program *Program) *EmitResult {
      return EmitFreshWithBuildInfo(context.Background(), program, EmitOptions{}, nil)
    }
    for _, options := range []string{
      `"strict":true,"incremental":true`,
      `"strict":true,"composite":true`,
      `"strict":true,"incremental":true,"sourceMap":true,"declarationMap":true`,
    } {
      var answers [2][]string
      for index, emit := range []func(*Program) *EmitResult{upstream, own} {
        project := open(t, nil, options)
        // One declaration cannot be written, which the emit reports by itself.
        project.edit("src/other.ts", 3)
        project.compile("first", ResidentChange{})
        project.disk.asked = nil
        result := emit(project.program())
        answer := project.disk.asked
        for _, name := range result.EmittedFiles {
          answer = append(answer, "emitted "+name.AsString())
        }
        for _, diagnostic := range result.Diagnostics {
          answer = append(answer, "reported "+diagnostic.String())
        }
        for name, file := range project.disk.files {
          answer = append(answer, "holds "+name+" "+file.text)
        }
        slices.Sort(answer)
        answers[index] = answer
      }
      if !slices.Equal(answers[0], answers[1]) {
        t.Errorf("%s: the emit did %q, upstream's %q", options, answers[1], answers[0])
      }
    }
  })
  t.Run("refused build information", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"incremental":true`)
    project.compile("first", ResidentChange{})
    project.disk.refused = []string{project.buildInformation()}
    project.compile("refused", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
    project.disk.refused = nil
    // The refusal left no state that could follow the rest.
    project.host.Rest()
    project.compile("allowed", ResidentChange{Complete: true})
  })
  t.Run("letter case", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"incremental":true`)
    project.disk.folds = true
    project.compile("first", ResidentChange{})
    // tsc trusts the spelling its build information holds, although the disk has
    // another. The answer is that of a build without it.
    project.forgets = true
    text := project.disk.files["/project/src/value.ts"].text
    delete(project.disk.files, "/project/src/value.ts")
    project.disk.write("/project/src/Value.ts", text)
    renamed := project.compile("renamed", ResidentChange{Complete: true, Paths: []string{"/project/src/Value.ts"}})
    if !slices.Contains(renamed.ProgramFiles, "/project/src/Value.ts") {
      t.Errorf("the former spelling stayed: %v", renamed.ProgramFiles)
    }
  })
  t.Run("related location", func(t *testing.T) {
    project := open(t, []string{"--pretty"}, `"strict":true,"incremental":true`)
    callee, text := "/project/src/callee.ts", "export function callee(size: number): void {}\n"
    project.disk.write(callee, text)
    project.disk.write("/project/src/call.ts", "import { callee } from \"./callee\";\ncallee();\n")
    project.compile("first", ResidentChange{})
    // The declaration stays as it was, so tsc repeats the caller's report from
    // its build information, with the parameter's former place.
    project.forgets = true
    project.disk.write(callee, "// Moved.\n\n"+text)
    project.compile("moved", ResidentChange{Complete: true, Paths: []string{callee}})
  })
  t.Run("lost export", func(t *testing.T) {
    for _, option := range []string{"incremental", "composite"} {
      project := open(t, nil, `"strict":true,"`+option+`":true`)
      project.edit("src/barrel.ts", 0)
      project.edit("src/added.ts", 1)
      project.compile("first", ResidentChange{})
      // A composite project records this declaration as the last that changed.
      project.compile("signature", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
      // The barrel's declaration is the same text without its target.
      deleted := project.compile("deleted", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", -1)}})
      if !strings.Contains(deleted.Output, "has no exported member 'value'") {
        t.Errorf("%s: the importer of the barrel kept its result: %q", option, deleted.Output)
      }
    }
  })
  t.Run("folded names", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"incremental":true`)
    project.disk.folds = true
    project.tsc(project.disk, project.options.Args)
    if first := project.compile("first", ResidentChange{}); first.Checked != 0 {
      t.Errorf("checked %d files that tsc's build information covers", first.Checked)
    }
  })
  t.Run("internal member", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"stripInternal":true`)
    shape := "/project/src/shape.ts"
    write := func(size string) string {
      project.disk.write(shape, "export interface Shape {\n  /** @internal */\n  size: "+size+";\n}\n")
      return shape
    }
    write("number")
    project.disk.write("/project/src/user.ts", "import { Shape } from \"./shape\";\nexport const use = (shape: Shape): number => shape.size;\n")
    project.compile("first", ResidentChange{})
    // The emit of the broken cycle compares the shape, and no check does.
    project.compile("broken elsewhere", ResidentChange{Complete: true, Paths: []string{write("string"), project.edit("src/value.ts", 3)}})
    if repaired := project.compile("repaired", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 0)}}); repaired.Status == 0 {
      t.Error("the user of the internal member kept its result")
    }
  })
  t.Run("global report", func(t *testing.T) {
    project := open(t, nil, `"strict":true,"incremental":true`)
    walk, text := "/project/src/walk.ts", "export function* walk() {\n  yield 1;\n}\n"
    project.disk.write(walk, text)
    project.compile("first", ResidentChange{})
    // Comparing the declaration raises the report before the check does, so
    // checkers of their own check the file, and the emit has to know its result.
    project.disk.write(walk, "// Moved.\n"+text)
    moved := project.compile("moved", ResidentChange{Complete: true, Paths: []string{walk}})
    if !strings.Contains(moved.Output, "TS2318") {
      t.Fatalf("the library must lack a global type: %q", moved.Output)
    }
    // A new tsc process checks no file here, so it meets no such report and
    // takes the word that there are errors out of the build information, which
    // holds the report itself. A watch leaves the file alone.
    // The checkers that raised the report are gone after a rest.
    for _, rest := range []func(){func() {}, project.host.Rest} {
      rest()
      project.disk.asked = nil
      if settled := project.host.Compile(ResidentChange{Complete: true}); settled.Output != moved.Output || settled.Status != moved.Status {
        t.Errorf("nothing changed, but the answer: %d %q", settled.Status, settled.Output)
      }
      if index := slices.IndexFunc(project.disk.asked, func(act string) bool { return strings.HasPrefix(act, "write ") }); index >= 0 {
        t.Errorf("nothing changed, but %s", project.disk.asked[index])
      }
    }
  })
  t.Run("statistics", func(t *testing.T) {
    lines := func(output string) (names []string) {
      for line := range strings.Lines(output) {
        name, _, _ := strings.Cut(line, ":")
        names = append(names, name)
      }
      return names
    }
    for _, options := range []string{`"strict":true`, `"strict":true,"incremental":true`} {
      project := open(t, []string{"--diagnostics"}, options)
      var ticks atomic.Int64
      project.options.Now = func() time.Time { return time.UnixMilli(ticks.Add(1)) }
      project.host = NewResidentCompilation(project.options)
      for index, change := range []ResidentChange{{}, {Complete: true, Paths: []string{"/project/src/value.ts"}}} {
        if index == 1 {
          project.edit("src/value.ts", 1)
        }
        _, output := project.tsc(&residentDisk{files: maps.Clone(project.disk.files), clock: project.disk.clock}, project.options.Args)
        want := lines(output)
        if !slices.Contains(want, "Config time") {
          t.Fatalf("tsc prints no statistics: %q", output)
        }
        if index == 1 {
          // An update reads no config.
          want = slices.DeleteFunc(want, func(name string) bool { return name == "Config time" })
        }
        if got := lines(project.host.Compile(change).Output); !slices.Equal(got, want) {
          t.Errorf("%s, compile %d: %q, want %q", options, index, got, want)
        }
      }
    }
  })
  t.Run("incremental later", func(t *testing.T) {
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    project.compile("turned on", ResidentChange{Complete: true, Paths: []string{project.configure(`"strict":true,"incremental":true`)}})
    project.compile("edited", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
    project.compile("turned off", ResidentChange{Complete: true, Paths: []string{project.configure(`"strict":true`)}})
  })
  t.Run("released", func(t *testing.T) {
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    for _, c := range []struct {
      name    string
      file    string
      variant int
    }{{"in place", "src/value.ts", 1}, {"loaded", "src/reader.ts", 1}} {
      previous := weak.Make(project.program())
      project.compile(c.name, ResidentChange{Complete: true, Paths: []string{project.edit(c.file, c.variant)}})
      runtime.GC()
      if previous.Value() != nil {
        t.Errorf("%s: the previous Program is still held", c.name)
      }
    }
    // Rest after the load, after an edit whose reports stay stored, and after
    // its repair.
    for _, variant := range []int{-1, 2, 0} {
      if variant >= 0 {
        edited := project.compile("before the rest", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", variant)}})
        if (edited.Status != 0) != (variant == 2) {
          t.Fatalf("variant %d: status %d", variant, edited.Status)
        }
        // Another declaration had the comparison follow the importers of the
        // value, of which src/reader.ts is the only one.
        value := project.program().PathKeyForFileName(tspath.RootedFilePathFromAbsolute("/project/src/value.ts"))
        if held, asked := HeldImporters(project.host, value); held != 0 || asked != 1 {
          t.Errorf("variant %d: the importers of %d files are still held, and %d import the value when asked", variant, held, asked)
        }
      }
      previous := weak.Make(project.program())
      project.disk.asked = nil
      project.host.Rest()
      runtime.GC()
      if previous.Value() != nil {
        t.Error("the rested host still holds the Program that was checked")
      }
      if len(project.disk.asked) != 0 {
        t.Errorf("the rest did %q", project.disk.asked)
      }
      rested, settled, replacements := HeldProgram(project.host)
      // The next compile would compare the same generation again.
      if !settled {
        t.Error("the rest forgot that the changes were compared")
      }
      if project.host.Rest(); project.program() != rested {
        t.Error("a second rest replaced a Program without checkers")
      }
      // A watch may rest any number of times between two edits.
      if replacements != 1 {
        t.Errorf("%d hosts of rests pile up", replacements)
      }
      project.compile("after the rest", ResidentChange{Complete: true})
    }
  })
  t.Run("foreign input", func(t *testing.T) {
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    // Nobody but the compiler can say what a manifest decides.
    note, manifest := "/project/note.txt", "/project/package.json"
    project.disk.write(note, "text\n")
    project.disk.write(manifest, `{"name":"project"}`)
    for _, c := range []struct {
      name, file string
      external   []string
      loaded     bool
    }{{"declared", note, []string{note}, false}, {"unknown", note, nil, true}, {"manifest", manifest, []string{manifest}, true}} {
      result := project.compile(c.name, ResidentChange{Complete: true, Paths: []string{c.file}, External: c.external})
      if result.Loaded != c.loaded || result.Parsed != 0 {
        t.Errorf("%s: loaded=%v parsed=%d", c.name, result.Loaded, result.Parsed)
      }
    }
  })
  t.Run("untold change", func(t *testing.T) {
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    project.edit("src/value.ts", 2)
    project.compile("incomplete", ResidentChange{})
    if asked := project.compile("invalidated", ResidentChange{Complete: true, Invalidate: true}); !asked.Loaded {
      t.Errorf("the asked load did not happen: %+v", asked)
    }
  })
  t.Run("overtaken edit", func(t *testing.T) {
    for _, change := range []ResidentChange{{Complete: true, Paths: []string{"/project/src/value.ts"}}, {}} {
      project := open(t, nil, `"strict":true`)
      project.compile("first", ResidentChange{})
      value := project.edit("src/value.ts", 1)
      project.disk.overtaken = map[string]string{value: residentSources["src/value.ts"][2]}
      // The next text breaks the reader, which the text told of does not.
      if result := project.host.Compile(change); change.Complete && result.Status != 0 {
        t.Errorf("the answer is not that of the text read first: %+v", result)
      }
      project.disk.overtaken = nil
      if told := project.compile("told", ResidentChange{Complete: true, Paths: []string{value}}); told.Status == 0 {
        t.Error("the later text did not reach the reader")
      }
    }
  })
  t.Run("imported config", func(t *testing.T) {
    project := newResidentProject(t, nil)
    config := func(more string) string {
      const file = "/project/tsconfig.json"
      project.disk.write(file, fmt.Sprintf(`{"compilerOptions":{"noLib":true,"types":[],"module":"nodenext","resolveJsonModule":true,"rootDir":".","outDir":"dist"%s},"include":["src"]}`, more))
      return file
    }
    manifest := "/project/package.json"
    config("")
    project.disk.write(manifest, `{"name":"project","type":"commonjs"}`)
    project.disk.write("/project/src/index.ts", "import * as config from \"../tsconfig.json\";\nimport * as manifest from \"../package.json\";\n// Kept.\nexport const both = [config, manifest];\n")
    project.compile("first", ResidentChange{})
    if result := project.compile("config", ResidentChange{Complete: true, Paths: []string{config(`,"removeComments":true`)}}); !result.Loaded {
      t.Errorf("the config was taken as a source alone: %+v", result)
    }
    project.disk.write(manifest, `{"name":"project","type":"module"}`)
    if result := project.compile("manifest", ResidentChange{Complete: true, Paths: []string{manifest}}); !result.Loaded {
      t.Errorf("the manifest was taken as a source alone: %+v", result)
    }
  })
  t.Run("jsx runtime", func(t *testing.T) {
    project := newResidentProject(t, nil)
    project.configure(`"strict":true,"jsx":"react-jsx"`)
    for name, attribute := range map[string]string{"first": "number", "second": "string"} {
      project.disk.write("/project/node_modules/"+name+"/jsx-runtime.d.ts", "export declare const jsx: number;\nexport namespace JSX { interface Element {} interface IntrinsicElements { item: { size: "+attribute+" } } }\n")
    }
    view := "/project/src/view.tsx"
    for _, runtime := range []string{"first", "second"} {
      project.disk.write(view, "/** @jsxImportSource "+runtime+" */\nexport const view = <item size={1} />;\n")
      project.compile(runtime, ResidentChange{Complete: true, Paths: []string{view}})
    }
  })
  t.Run("declined", func(t *testing.T) {
    for _, args := range [][]string{
      {"--showConfig"},
      {"--listFilesOnly"},
      {"--traceResolution"},
      {"--generateTrace", "trace"},
      {"--version"},
      {"--help"},
      {"--init"},
      {"--watch"},
      {"--noSuchOption"},
      {"src/value.ts"},
      {"-p", "missing.json"},
    } {
      project := open(t, args, `"strict":true`)
      before := maps.Clone(project.disk.files)
      result := NewResidentCompilation(project.options).Compile(ResidentChange{})
      if !result.Declined || result.Output != "" || !maps.Equal(before, project.disk.files) {
        t.Errorf("%v: %+v", args, result)
      }
    }
    project := open(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    config := "/project/tsconfig.json"
    text := project.disk.files[config].text
    delete(project.disk.files, config)
    if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{config}}); !result.Declined {
      t.Errorf("a missing config: %+v", result)
    }
    edited := project.edit("src/value.ts", 2)
    if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{edited}}); !result.Declined {
      t.Errorf("a config that is still missing: %+v", result)
    }
    project.disk.write(config, text)
    project.compile("restored", ResidentChange{Complete: true, Paths: []string{config}})
  })
}

// TestResidentCompilationCostsWhatTheEditMoved verifies which files each kind of
// edit makes a resident compile read, ask about, check and write, so that no
// cycle grows with the project (samchon/ttsc#2601, samchon/ttsc#2766).
//
//  1. Emit a project of four files. Then change nothing, save a file as it is,
//     and edit its comment, its body and its declaration. Each compile reads that
//     file once, resolves its name once and lists no directory. Only the
//     declaration has the importer checked and written.
//  2. Edit the config: every file is read once and none is parsed.
//  3. Repeat without outputs, with build information, which is asked for before
//     and after each compile, and as a composite project, which writes no
//     declaration that stayed the same. A host that rests before every compile
//     does the same work.
//
// @evidence contracts/testing.md#behavioral-verification The disk records every operation of the actual ResidentCompilation, and each compile is also compared with tsc.
// @evidence contracts/testing.md#independent-expectations The paths follow from the authored sources: which file is edited, who imports it and which outputs the options name.
// @evidence contracts/testing.md#distinguishing-cases Six kinds of change under four kinds of build, two of them also with a resting host, separate a repeated read, a needless check, a needless write and a listing.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationCostsWhatTheEditMoved(t *testing.T) {
  const source, config = "/project/src/value.ts", "/project/tsconfig.json"
  for _, c := range []struct {
    name    string
    args    []string
    options string
    // writes says that outputs are written, records that build information is,
    // and skips that an equal declaration is not.
    writes, records, skips bool
    // rests has the host rest before every compile.
    rests bool
  }{
    {name: "emit", writes: true},
    {name: "no emit", args: []string{"--noEmit"}},
    {name: "incremental", options: `,"incremental":true`, writes: true, records: true},
    {name: "composite", options: `,"composite":true`, writes: true, records: true, skips: true},
    {name: "rested", writes: true, rests: true},
    {name: "rested composite", options: `,"composite":true`, writes: true, records: true, skips: true, rests: true},
  } {
    project := newResidentProject(t, c.args)
    project.configure(`"strict":true` + c.options)
    for _, name := range []string{"src/value.ts", "src/reader.ts", "src/other.ts"} {
      project.edit(name, 0)
    }
    project.compile("first", ResidentChange{})
    for _, s := range []struct {
      name string
      // text is what the source is saved with, and none leaves it alone.
      text    string
      checked int
      // declares says that the source's declaration moved, not its importer's.
      declares bool
    }{
      {name: "nothing"},
      {name: "saved", text: residentSources["src/value.ts"][0]},
      {name: "comment", text: "export const value: number = /* Why. */ 1;\n", checked: 1},
      {name: "body", text: residentSources["src/value.ts"][1], checked: 1},
      {name: "declaration", text: residentSources["src/value.ts"][2], checked: 2, declares: true},
    } {
      change := ResidentChange{Complete: true}
      var want []string
      if s.text != "" {
        project.disk.write(source, s.text)
        change.Paths = []string{source}
        want = append(want, "read "+source, "resolve "+source)
      }
      if c.writes && s.checked != 0 {
        want = append(want, "write /project/dist/value.js")
        if s.declares || !c.skips {
          want = append(want, "write /project/dist/value.d.ts")
        }
        if s.declares {
          want = append(want, "write /project/dist/reader.js")
          if !c.skips {
            want = append(want, "write /project/dist/reader.d.ts")
          }
        }
      }
      if c.records {
        information := project.buildInformation()
        want = append(want, "ask "+information, "ask "+information)
        if s.checked != 0 {
          want = append(want, "write "+information)
        }
      }
      if c.rests {
        project.host.Rest()
      }
      result := project.compile(c.name+", "+s.name, change)
      if result.Loaded || result.Parsed != min(s.checked, 1) || result.Checked != s.checked {
        t.Errorf("%s, %s: loaded=%v parsed=%d checked=%d, want %d checked", c.name, s.name, result.Loaded, result.Parsed, result.Checked, s.checked)
      }
      // Upstream resolves the places of package manifests for each build
      // information it may write.
      did := slices.DeleteFunc(slices.Clone(project.disk.asked), func(act string) bool {
        return c.records && strings.HasPrefix(act, "resolve ") && strings.HasSuffix(act, "/package.json")
      })
      slices.Sort(want)
      slices.Sort(did)
      if !slices.Equal(did, want) {
        t.Errorf("%s, %s: the compiler did %q, want %q", c.name, s.name, did, want)
      }
    }
    want := []string{"read " + config}
    for _, member := range project.members {
      want = append(want, "read "+member)
    }
    loaded := project.compile(c.name+", config", ResidentChange{Complete: true, Paths: []string{project.configure(`"strict":true,"removeComments":true` + c.options)}})
    reads := slices.DeleteFunc(slices.Clone(project.disk.asked), func(act string) bool { return !strings.HasPrefix(act, "read ") })
    slices.Sort(want)
    slices.Sort(reads)
    if !loaded.Loaded || loaded.Parsed != 0 || !slices.Equal(reads, want) {
      t.Errorf("%s, config: loaded=%v parsed=%d read %q, want %q", c.name, loaded.Loaded, loaded.Parsed, reads, want)
    }
  }
}

// residentProject is one resident compile, and the disk it shares with nobody
// but the test.
type residentProject struct {
  t       *testing.T
  disk    *residentDisk
  options ResidentCompilationOptions
  host    *ResidentCompilation
  // members are the Program's files as the last load named them.
  members []string
  // forgets compares with a tsc process that finds no build information.
  forgets bool
}

func newResidentProject(t *testing.T, args []string) *residentProject {
  t.Helper()
  disk := &residentDisk{files: map[string]residentFile{}}
  disk.write("/project/src/library.d.ts", residentLibrary)
  options := ResidentCompilationOptions{
    Args:             append([]string{"-p", "/project/tsconfig.json"}, args...),
    CurrentDirectory: "/project",
    LibraryDirectory: "/compiler",
    FS:               disk,
    Start:            command.Start,
  }
  return &residentProject{t: t, disk: disk, options: options, host: NewResidentCompilation(options)}
}

// program is the Program the resident compile holds.
func (p *residentProject) program() *Program {
  held, _, _ := HeldProgram(p.host)
  return held
}

// configure writes the config and returns its path.
func (p *residentProject) configure(options string) string {
  const file = "/project/tsconfig.json"
  if !strings.Contains(options, `"declaration"`) {
    options += `,"declaration":true`
  }
  p.disk.write(file, fmt.Sprintf(`{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist",%s},"include":["src"]}`, options))
  return file
}

// buildInformation names the build information the project keeps.
func (p *residentProject) buildInformation() string {
  p.t.Helper()
  for name := range p.disk.files {
    if strings.HasSuffix(name, ".tsbuildinfo") {
      return name
    }
  }
  p.t.Fatalf("no build information in %v", slices.Sorted(maps.Keys(p.disk.files)))
  return ""
}

// edit gives one source a variant, or removes it, and returns its path.
func (p *residentProject) edit(name string, variant int) string {
  file := "/project/" + name
  if variant < 0 || residentSources[name][variant] == "" {
    delete(p.disk.files, file)
  } else {
    p.disk.write(file, residentSources[name][variant])
  }
  return file
}

// tsc runs upstream's command on disk.
func (p *residentProject) tsc(disk *residentDisk, args []string) (int, string) {
  system := command.Start(&p.options, disk).(tsc.System)
  result := execute.CommandLine(context.Background(), system, args, nil)
  return int(result.Status), system.Writer().(fmt.Stringer).String()
}

// compile answers change and requires what a new process does with the disk as
// it was before.
func (p *residentProject) compile(name string, change ResidentChange) ResidentCompilationResult {
  p.t.Helper()
  copied := func() *residentDisk {
    return &residentDisk{files: maps.Clone(p.disk.files), refused: p.disk.refused, clock: p.disk.clock, folds: p.disk.folds}
  }
  _, listing := p.tsc(copied(), append(slices.Clone(p.options.Args), "--listFilesOnly", "--pretty", "false"))
  disk, full := copied(), copied()
  status, output := p.tsc(disk, p.options.Args)
  p.disk.asked = nil
  result := p.host.Compile(change)
  if p.forgets || result.Status != status || result.Output != output {
    // tsc may have repeated what its build information holds although the edit
    // outdated it. A build that finds none decides.
    maps.DeleteFunc(full.files, func(name string, _ residentFile) bool {
      return strings.HasSuffix(name, ".tsbuildinfo")
    })
    status, output = p.tsc(full, p.options.Args)
    // That build writes every declaration, so the last of them counts as the
    // last that changed. A resident compile that starts over records the same
    // one. Otherwise only the build that knew the former ones can say it.
    for name, file := range full.files {
      if !p.forgets && strings.HasSuffix(name, ".tsbuildinfo") {
        file.text = latestDeclaration.ReplaceAllLiteralString(file.text, latestDeclaration.FindString(disk.files[name].text))
        full.files[name] = file
      }
    }
    disk = full
  }
  if result.Declined || result.Status != status || result.Output != output {
    p.t.Fatalf("%s: declined=%v status=%d output=%q\ntsc status=%d output=%q", name, result.Declined, result.Status, result.Output, status, output)
  }
  var listed []string
  for line := range strings.Lines(listing) {
    if strings.HasPrefix(line, "/") {
      listed = append(listed, strings.TrimSpace(line))
    }
  }
  if result.Loaded {
    p.members = result.ProgramFiles
  } else if result.ProgramFiles != nil {
    p.t.Errorf("%s: an update named the files again: %v", name, result.ProgramFiles)
  }
  if !slices.Equal(p.members, listed) {
    p.t.Errorf("%s: Program files %v, tsc lists %v", name, p.members, listed)
  }
  for _, file := range slices.Sorted(maps.Keys(disk.files)) {
    want := disk.files[file].text
    own, ok := p.disk.files[file]
    if ok && own.text == "" && len(p.disk.refused) != 0 && strings.HasSuffix(file, ".tsbuildinfo") {
      // ResidentCompilation says that it records nothing after a refusal.
      continue
    }
    if ok && strings.HasSuffix(file, ".tsbuildinfo") && own.text != want {
      own.text, want = withoutStatedDifferences(p.t, own.text, want)
    }
    if !ok || own.text != want {
      p.t.Errorf("%s: %s exists=%v\nresident=%q\ntsc=%q", name, file, ok, own.text, want)
    }
  }
  if len(p.disk.files) != len(disk.files) {
    p.t.Errorf("%s: the resident compile left other files than tsc", name)
  }
  return result
}

// latestDeclaration is where a composite project's build information names the
// declaration that changed last.
var latestDeclaration = regexp.MustCompile(`"latestChangedDtsFile":"[^"]*"`)

// withoutStatedDifferences takes out of both build informations what
// ResidentCompilation says it records otherwise than tsc: the signatures of
// files without a written declaration, the former ones among them, and, in a
// project that writes none, the results of files that tsc still has to check or
// whose diagnostics it keeps although they have to be found again. Everything
// else stays compared, above all a result that the resident compile claims
// against a diagnostic of tsc.
func withoutStatedDifferences(t *testing.T, own, tsc string) (string, string) {
  t.Helper()
  decode := func(text string) (document map[string]any, infos []any) {
    if err := json.Unmarshal([]byte(text), &document); err != nil {
      t.Fatalf("%v in %q", err, text)
    }
    infos, _ = document["fileInfos"].([]any)
    // A CommonJS module whose signature is its text hash is that hash alone.
    for index, info := range infos {
      if version, ok := info.(string); ok {
        infos[index] = map[string]any{"version": version, "impliedNodeFormat": 1.0}
      }
    }
    return document, infos
  }
  ours, ourInfos := decode(own)
  theirs, theirInfos := decode(tsc)
  options, _ := theirs["options"].(map[string]any)
  declares := options["declaration"] == true || options["composite"] == true
  // Files are numbered from 1 in both.
  refused := map[int]bool{}
  entries, _ := theirs["emitDiagnosticsPerFile"].([]any)
  for _, entry := range entries {
    if pair, ok := entry.([]any); ok {
      refused[int(pair[0].(float64))] = true
    }
  }
  for index := range min(len(ourInfos), len(theirInfos)) {
    if !declares || refused[index+1] {
      delete(ourInfos[index].(map[string]any), "signature")
      delete(theirInfos[index].(map[string]any), "signature")
    }
  }
  // A declaration that cannot be written keeps the signature of the former one,
  // which a build that finds no build information does not know.
  for _, document := range []map[string]any{ours, theirs} {
    const written = "emitSignatures"
    entries, _ := document[written].([]any)
    kept := slices.DeleteFunc(slices.Clone(entries), func(entry any) bool {
      if pair, ok := entry.([]any); ok {
        entry = pair[0]
      }
      file, _ := entry.(float64)
      return refused[int(file)]
    })
    if document[written] = kept; len(kept) == 0 {
      delete(document, written)
    }
  }
  if !declares {
    const results = "semanticDiagnosticsPerFile"
    // A file is listed by its number alone while it waits for a check, and with
    // its diagnostics after one that found some.
    list := func(document map[string]any) (entries []any, waits map[any]bool) {
      entries, _ = document[results].([]any)
      waits = map[any]bool{}
      for _, entry := range entries {
        if pair, ok := entry.([]any); ok {
          waits[pair[0]] = false
        } else {
          waits[entry] = true
        }
      }
      return entries, waits
    }
    ourEntries, ourWaits := list(ours)
    theirEntries, theirWaits := list(theirs)
    unproven := func(entry any) bool {
      if pair, ok := entry.([]any); ok {
        entry = pair[0]
      }
      waits, listed := theirWaits[entry]
      return listed && (waits || ourWaits[entry])
    }
    ours[results] = slices.DeleteFunc(slices.Clone(ourEntries), unproven)
    theirs[results] = slices.DeleteFunc(slices.Clone(theirEntries), unproven)
    for _, document := range []map[string]any{ours, theirs} {
      if len(document[results].([]any)) == 0 {
        delete(document, results)
      }
    }
  }
  encode := func(document map[string]any) string {
    text, err := json.Marshal(document)
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }
  return encode(ours), encode(theirs)
}

// residentFile is one text with the time it was written.
type residentFile struct {
  text     string
  modified time.Time
}

// residentDisk is a case-sensitive disk of text files held in memory.
// Directories exist while a file lies below them, and each write has a time of
// its own. The compiler reads and writes from several goroutines.
type residentDisk struct {
  mutex sync.RWMutex
  files map[string]residentFile
  // refused are the places that take no write.
  refused []string
  clock   int64
  // folds makes names equal that differ in letter case alone.
  folds bool
  // asked lists what the compiler did with the disk: read, ask, list, resolve or
  // write, each with the path.
  asked []string
  // overtaken holds the text a file gets right after it was read next.
  overtaken map[string]string
}

func (d *residentDisk) note(act, name string) {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  d.asked = append(d.asked, act+" "+name)
}

var _ innervfs.FS = (*residentDisk)(nil)

// spelling returns the name the disk holds file under, or file itself.
func (d *residentDisk) spelling(file string) string {
  if _, ok := d.files[file]; !ok && d.folds {
    for held := range d.files {
      if strings.EqualFold(held, file) {
        return held
      }
    }
  }
  return file
}

func (d *residentDisk) find(file string) (residentFile, bool) {
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  found, ok := d.files[d.spelling(file)]
  return found, ok
}

func (d *residentDisk) write(file, text string) {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  d.clock++
  d.files[d.spelling(file)] = residentFile{text: text, modified: time.Unix(d.clock, 0)}
}

func (d *residentDisk) CaseSensitivity() tspath.CaseSensitivity {
  if d.folds {
    return tspath.CaseInsensitive
  }
  return tspath.CaseSensitive
}

func (d *residentDisk) FileExists(file tspath.RootedFilePath) bool {
  d.note("ask", file.AsString())
  _, ok := d.find(file.AsString())
  return ok
}

func (d *residentDisk) ReadFile(file tspath.RootedFilePath) (string, bool) {
  d.note("read", file.AsString())
  found, ok := d.find(file.AsString())
  if text, moves := d.overtaken[file.AsString()]; moves {
    d.write(file.AsString(), text)
  }
  return found.text, ok
}

func (d *residentDisk) WriteFile(file tspath.RootedFilePath, text string) error {
  d.note("write", file.AsString())
  if slices.Contains(d.refused, file.AsString()) {
    return fs.ErrPermission
  }
  d.write(file.AsString(), text)
  return nil
}

func (d *residentDisk) AppendFile(file tspath.RootedFilePath, text string) error {
  found, _ := d.find(file.AsString())
  d.write(file.AsString(), found.text+text)
  return nil
}

func (d *residentDisk) Remove(name tspath.RootedPath) error {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  for file := range d.files {
    if file == name.AsString() || strings.HasPrefix(file, name.AsString()+"/") {
      delete(d.files, file)
    }
  }
  return nil
}

func (d *residentDisk) Chtimes(name tspath.RootedPath, _ time.Time, modified time.Time) error {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  found, ok := d.files[name.AsString()]
  if !ok {
    return fs.ErrNotExist
  }
  found.modified = modified
  d.files[name.AsString()] = found
  return nil
}

func (d *residentDisk) DirectoryExists(directory tspath.RootedDirectoryPath) bool {
  entries := d.GetAccessibleEntries(directory)
  return len(entries.Files)+len(entries.Directories) != 0
}

func (d *residentDisk) GetAccessibleEntries(directory tspath.RootedDirectoryPath) innervfs.Entries {
  d.note("list", directory.AsString())
  prefix := strings.TrimSuffix(directory.AsString(), "/") + "/"
  var entries innervfs.Entries
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  for file := range d.files {
    below, inside := strings.CutPrefix(file, prefix)
    if !inside {
      continue
    }
    if child, _, nested := strings.Cut(below, "/"); !nested {
      entries.Files = append(entries.Files, below)
    } else if !slices.Contains(entries.Directories, child) {
      entries.Directories = append(entries.Directories, child)
    }
  }
  slices.Sort(entries.Files)
  slices.Sort(entries.Directories)
  return entries
}

func (d *residentDisk) Stat(name tspath.RootedPath) innervfs.FileInfo {
  d.note("ask", name.AsString())
  if found, ok := d.find(name.AsString()); ok {
    return residentFileInfo{residentFile: found, name: path.Base(name.AsString())}
  }
  return nil
}

func (d *residentDisk) Realpath(name tspath.RootedPath) tspath.RootedPath {
  d.note("resolve", name.AsString())
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  return tspath.RootedPathFromAbsolute(d.spelling(name.AsString()))
}

type residentFileInfo struct {
  residentFile
  name string
}

func (i residentFileInfo) Name() string       { return i.name }
func (i residentFileInfo) Size() int64        { return int64(len(i.text)) }
func (i residentFileInfo) Mode() fs.FileMode  { return 0o644 }
func (i residentFileInfo) ModTime() time.Time { return i.modified }
func (i residentFileInfo) IsDir() bool        { return false }
func (i residentFileInfo) Sys() any           { return nil }
