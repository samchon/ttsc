package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSkipsSpentComparisons verifies that a noEmit reload
// needs no declaration comparison when every checked source has changed.
//
//  1. Hold a checked project and its first implementation's signature record.
//  2. Replace more than 32 files, reporting even a possible unchanged file.
//     Inspect the signature records on both sides of the replacement.
//  3. Change the exported type of one member and require its reader's error.
//     Repair it and require the next equal save to check nothing.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler reloads a large batch and then updates its new graph. FileInfo records expose work on both generations.
// @evidence contracts/testing.md#independent-expectations A fresh snapshot uses text versions. A number typed reader rejects a string export. Two distinct implementation bodies have the same declaration.
// @evidence contracts/testing.md#distinguishing-cases A surviving source or a checked library preserves comparison, as do emitted files and persisted incremental state. Complete replacements run with and without resting.
// @evidence contracts/testing.md#execution-ownership The Go unit uses one private in-memory compiler and disk per case, with no child process or watcher.
func TestResidentCompilationSkipsSpentComparisons(t *testing.T) {
  const value = "/project/src/value.ts"
  const reader = "/project/src/reader.ts"
  const plain = `"strict":true,"skipLibCheck":true`
  for _, row := range []struct {
    name, options string
    emit, keep    bool
    rest, fresh   bool
  }{
    {name: "all", options: plain, fresh: true},
    {name: "after rest", options: plain, rest: true, fresh: true},
    {name: "one unchanged", options: plain, keep: true},
    {name: "checked library", options: `"strict":true`},
    {name: "output", options: plain, emit: true},
    {name: "build info", options: plain + `,"incremental":true`},
  } {
    t.Run(row.name, func(t *testing.T) {
      var args []string
      if !row.emit {
        args = []string{"--noEmit"}
      }
      project := newResidentProject(t, args)
      project.configure(row.options)
      paths := []string{value, reader}
      for index := 0; index < 40; index++ {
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
      result := compile(ResidentChange{Complete: true, Paths: paths}, false)
      current := CompilationFileInfo(project.host, value)
      if !result.Loaded || previous == nil || current == nil || previous.Version() == current.Version() {
        t.Fatal("expected distinct source versions across a reload")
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
