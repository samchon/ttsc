package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationCostsWhatTheEditMoved verifies which files each kind of
// edit makes a resident compile read, ask about, check and write, so that no
// cycle grows with the project (samchon/ttsc#2601, samchon/ttsc#2766).
//
//  1. Emit a project of four files. Then change nothing, save a file as it is,
//     and edit its comment, its body and its declaration. Each compile reads that
//     file once, resolves no spelling on this case-sensitive disk and lists
//     no directory. Only the declaration has the importer checked and written.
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
    project := openResidentProject(t, c.args, `"strict":true`+c.options)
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
        want = append(want, "read "+source)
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
