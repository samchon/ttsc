package compiler_test

import (
  "context"
  "fmt"
  "io/fs"
  "maps"
  "slices"
  "strings"
  "testing"
  "time"

  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationWritesARefusedOutputAgain verifies an output the disk
// refused is reported and written by the next compile, whatever that compile is
// asked for (samchon/ttsc#2764, samchon/ttsc#2867).
//
// Its source counts as built after the refusal, so nothing would write the
// output again until somebody edits that source.
//
//  1. Refuse outputs of a source once: the answer reports them and the others are
//     written. The next compile writes the refused ones, whether nothing,
//     another source, the host or that source changed. Where tsc ends the
//     process instead, the answer is stated here.
//  2. Start from a refusal that tsc recorded, refuse a host that emits its own
//     Program, and refuse the build information itself.
//  3. Emit without a refusal: files, reports, build information and operations on
//     the disk are those of upstream's own emit.
//  4. Delete an output instead: it stays away until its source changes, as with
//     tsc --watch.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation and EmitFreshWithBuildInfo write to a disk that refuses places; answers, files and operations are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle, and upstream's own emit for the last contrast. Where it panics on a refused output, the answer is the message a plain tsc prints for the authored refusals.
// @evidence contracts/testing.md#distinguishing-cases A script, a declaration, maps and build information are refused under each kind of build, and each kind of next compile follows. A deleted output contrasts with a refused one.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationWritesARefusedOutputAgain(t *testing.T) {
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
        project := openResidentProject(t, nil, c.options)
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
      project := openResidentProject(t, nil, c.options)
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
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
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
  t.Run("refused build information", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    project.compile("first", ResidentChange{})
    project.disk.refused = []string{project.buildInformation()}
    project.compile("refused", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
    project.disk.refused = nil
    // The refusal left no state that could follow the rest.
    project.host.Rest()
    project.compile("allowed", ResidentChange{Complete: true})
  })
  t.Run("ordinary output", func(t *testing.T) {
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
        project := openResidentProject(t, nil, options)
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
  t.Run("deleted output", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    output := "/project/dist/other.js"
    delete(project.disk.files, output)
    if result := project.host.Compile(ResidentChange{Complete: true}); result.Declined {
      t.Errorf("nothing changed: %+v", result)
    }
    if _, ok := project.disk.files[output]; ok {
      t.Error("an unchanged source was written again")
    }
    project.compile("its source changed", ResidentChange{Complete: true, Paths: []string{project.edit("src/other.ts", 1)}})
  })
}
