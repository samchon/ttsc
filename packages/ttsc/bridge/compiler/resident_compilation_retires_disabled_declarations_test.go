package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRetiresDisabledDeclarations changes only the output
// contract of a project with an unprintable public type (#3432).
//
//  1. Export a class with a private field and observe its declaration error.
//  2. Disable declarations, inspect the held results and repeat the save.
//  3. Enable declarations again and repair the export.
//  4. Keep an unrelated semantic error across the same configuration edit.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler changes options on a live program and on restored build information. The unit observes diagnostics, pending writes and subsequent builds.
// @evidence contracts/testing.md#independent-expectations TS4094 requires a declaration check. The fresh compiler supplies the script outputs and build information, including pending script kinds. TS2322 is independent of declaration output.
// @evidence contracts/testing.md#distinguishing-cases Script emit can report an obsolete error immediately. A fixed check can hide it and an incremental check can persist it. Re-enabling declarations must find the error again.
// @evidence contracts/testing.md#execution-ownership Each Go subtest owns its in-memory disk and compiler instances.
func TestResidentCompilationRetiresDisabledDeclarations(t *testing.T) {
  for _, mode := range []string{"emit", "fixed", "incremental", "restore"} {
    t.Run(mode, func(t *testing.T) {
      options := `"strict":true`
      var args []string
      if mode != "emit" {
        args = []string{"--noEmit"}
      }
      if mode == "incremental" || mode == "restore" {
        options += `,"incremental":true`
      }
      p := openResidentProject(t, args, options)
      p.edit("src/other.ts", 3)
      requirePrivate := func(result ResidentCompilationResult) {
        t.Helper()
        if result.Status == 0 || !strings.Contains(result.Output, "TS4094") {
          t.Fatalf("missing private field diagnostic: %+v", result)
        }
      }
      requirePrivate(p.compile("private field", ResidentChange{}))
      const script = "/project/dist/other.js"
      before := p.disk.files[script]
      p.host.Rest()
      if mode == "restore" {
        p.buildInformation()
        p.host = NewResidentCompilation(p.options)
      }
      change := ResidentChange{Complete: true, Paths: []string{p.configure(options + `,"declaration":false`)}}
      disabled := p.host.Compile(change)
      if disabled.Declined || disabled.Status != 0 || disabled.Output != "" {
        t.Errorf("declarations disabled: %+v", disabled)
      }
      if stored, queued := HeldDeclarationWork(p.host); stored != 0 || queued != 0 {
        t.Errorf("retained disabled declaration work: stored=%d queued=%d", stored, queued)
      }
      if mode == "emit" && (before.text == "" || before != p.disk.files[script]) {
        t.Error("missing or rewritten unchanged script")
      }
      // Compare even the saved pending kinds with a build that cannot
      // inherit an error from the former configuration.
      p.forgets = true
      if same := p.compile("same", ResidentChange{Complete: true}); same.Checked != 0 || same.Parsed != 0 {
        t.Errorf("repeated save parsed %d and checked %d", same.Parsed, same.Checked)
      }
      p.forgets = false
      requirePrivate(p.compile("enabled again", ResidentChange{Complete: true, Paths: []string{p.configure(options)}}))
      p.compile("repair", ResidentChange{Complete: true, Paths: []string{p.edit("src/other.ts", 0)}})
    })
  }
  p := openResidentProject(t, nil, `"strict":true`)
  p.edit("src/value.ts", 2)
  p.edit("src/other.ts", 3)
  p.compile("both errors", ResidentChange{})
  result := p.compile("keep reader error", ResidentChange{Complete: true, Paths: []string{p.configure(`"strict":true,"declaration":false`)}})
  if !strings.Contains(result.Output, "TS2322") || strings.Contains(result.Output, "TS4094") {
    t.Errorf("wrong surviving diagnostic: %s", result.Output)
  }
}
