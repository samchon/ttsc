package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSkipsSpentComparisons verifies that a noEmit edit
// needs no declaration comparison when every checked source has changed.
//
//  1. Hold a checked project and its first implementation's signature record.
//  2. Replace files in place and across a reload, reporting even an unchanged
//     file. Inspect the signature records on both sides of the replacement.
//  3. Change the exported type of one member and require its reader's error.
//     Repair it and require the next equal save to check nothing.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler updates or reloads the graph before a second edit. FileInfo records expose work on both generations.
// @evidence contracts/testing.md#independent-expectations A fresh snapshot uses text versions. A number typed reader rejects a string export. Two distinct implementation bodies have the same declaration.
// @evidence contracts/testing.md#distinguishing-cases In-place and loaded graphs both keep comparisons for a surviving source, checked library, emitted files or persisted state. A skipped declaration cannot substitute for a checked edit.
// @evidence contracts/testing.md#execution-ownership The Go unit uses one private in-memory compiler and disk per case, with no child process or watcher.
func TestResidentCompilationSkipsSpentComparisons(t *testing.T) {
  const value = "/project/src/value.ts"
  const reader = "/project/src/reader.ts"
  const plain = `"strict":true,"skipLibCheck":true`
  for _, row := range []struct {
    name, options string
    emit, keep    bool
    rest, fresh   bool
    inPlace, swap bool
    extra         int
  }{
    {name: "all", options: plain, fresh: true},
    {name: "after rest", options: plain, rest: true, fresh: true},
    {name: "one unchanged", options: plain, keep: true},
    {name: "checked library", options: `"strict":true`},
    {name: "output", options: plain, emit: true},
    {name: "build info", options: plain + `,"incremental":true`},
    {name: "in place", options: plain, inPlace: true, rest: true, fresh: true},
    {name: "in place limit", options: plain, inPlace: true, extra: 30, fresh: true},
    {name: "in place unchanged", options: plain, inPlace: true, extra: 1, keep: true, swap: true},
    {name: "in place 33 checked", options: plain, inPlace: true, extra: 31, keep: true},
    {name: "in place checked library", options: `"strict":true`, inPlace: true},
    {name: "in place output", options: plain, inPlace: true, emit: true},
    {name: "in place build info", options: plain + `,"incremental":true`, inPlace: true},
  } {
    t.Run(row.name, func(t *testing.T) {
      var args []string
      if !row.emit {
        args = []string{"--noEmit"}
      }
      project := newResidentProject(t, args)
      project.configure(row.options)
      paths := []string{value, reader}
      const skipped = "/project/src/skipped.d.ts"
      extra := row.extra
      if !row.inPlace {
        extra = 40
      }
      if row.swap {
        project.disk.write(skipped, "export {};\n")
      }
      for index := range extra {
        paths = append(paths, fmt.Sprintf("/project/src/m%d.ts", index))
      }
      write := func(revision int) {
        project.edit("src/value.ts", revision)
        project.disk.write(reader, fmt.Sprintf("import { value } from './value'; export const n: number = value + %d;\n", revision))
        for index, path := range paths[2:] {
          if !row.keep || index != 0 || revision == 0 {
            project.disk.write(path, fmt.Sprintf("export const x: number = %d;\n", revision))
          }
        }
      }
      write(0)
      compile := func(change ResidentChange, failure bool) ResidentCompilationResult {
        t.Helper()
        result := project.host.Compile(change)
        if result.Declined || (result.Status != 0) != failure || failure && strings.Count(result.Output, "TS2322") != 1 {
          t.Fatalf("declined=%v status=%d output=%q", result.Declined, result.Status, result.Output)
        }
        return result
      }
      compile(ResidentChange{}, false)
      if row.rest {
        project.host.Rest()
      }
      previous := CompilationFileInfo(project.host, value)
      write(1)
      if row.swap {
        // The number of edits now matches the number of checked sources.
        // One edit changed a skipped declaration in place of a checked file.
        project.disk.write(skipped, "export {};\n\n")
        paths = append(paths, skipped)
      }
      result := compile(ResidentChange{Complete: true, Paths: paths}, false)
      current := CompilationFileInfo(project.host, value)
      if result.Loaded == row.inPlace || previous == nil || current == nil || previous.Version() == current.Version() {
        t.Fatalf("expected distinct source versions, loaded=%v", result.Loaded)
      }
      if row.fresh {
        if previous.Signature() != previous.Version() || current.Signature() != current.Version() {
          t.Error("compared declarations with no checked source to reuse")
        }
      } else if current.Signature() == current.Version() {
        t.Error("lost incremental comparison despite retained work")
      }
      if row.emit && project.disk.files["/project/dist/value.js"].text == "" {
        t.Error("missing emitted script")
      }
      if strings.Contains(row.options, "incremental") {
        project.buildInformation()
      }
      edit := ResidentChange{Complete: true, Paths: []string{value}}
      project.edit("src/value.ts", 2)
      compile(edit, true)
      project.edit("src/value.ts", 0)
      compile(edit, false)
      if same := compile(edit, false); same.Loaded || same.Parsed != 0 || same.Checked != 0 {
        t.Errorf("equal save: loaded=%v parsed=%d checked=%d", same.Loaded, same.Parsed, same.Checked)
      }
    })
  }
}
