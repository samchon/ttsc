package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// Verifies that a global discovered during checking cannot suppress the
// other errors on an unchanged save (#3523).
//
//  1. Compile a generator and an unrelated invalid assignment.
//  2. Repeat the save before and after rest, then reload the project.
//  3. Repair and revert the assignment, then repair the generator.
//  4. Remove a required global, restore it and finish with a clean save.
//
// @evidence contracts/testing.md#behavioral-verification The resident command runs on an in-memory disk. Each compile compares the report, exit status, file list and outputs with a fresh command.
// @evidence contracts/testing.md#independent-expectations The generator needs IterableIterator. The string assignment violates number. Missing Array blocks checking before either file runs. Both commands share the checker.
// @evidence contracts/testing.md#distinguishing-cases The same bytes must preserve two diagnostics before and after rest. A new generation can lose either error or stop earlier. Both checking and emitting commands must reuse completed work.
// @evidence contracts/testing.md#execution-ownership Each Go subtest owns its compiler and disk. Both commands run in process.
func TestResidentCompilationRepeatsLateGlobals(t *testing.T) {
  for _, row := range []struct {
    name string
    args []string
  }{
    {"check", []string{"--noEmit"}},
    {"emit", []string{"--pretty", "false"}},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := newResidentProject(t, row.args)
      p.configure(`"strict":true,"declaration":false`)
      const walk = "/project/src/walk.ts"
      const library = "/project/src/library.d.ts"
      p.disk.write(walk, "export function* walk() { yield 1; }\n")
      assignment := p.edit("src/other.ts", 2)
      edit := ResidentChange{Complete: true, Paths: []string{assignment}}
      first := p.compile("initial", ResidentChange{})
      if !strings.Contains(first.Output, "TS2318") || !strings.Contains(first.Output, "IterableIterator") || !strings.Contains(first.Output, "TS2322") {
        t.Fatalf("expected both errors: %q", first.Output)
      }
      repeat := func(name string) {
        t.Helper()
        held := p.program()
        same := p.compile(name, edit)
        if same.Loaded || same.Parsed != 0 || same.Checked != 0 || p.program() != held {
          t.Errorf("%s repeated work: %+v", name, same)
        }
        for _, action := range p.disk.asked {
          if strings.HasPrefix(action, "write ") {
            t.Errorf("%s repeated %s", name, action)
          }
        }
      }
      repeat("unchanged before rest")
      p.host.Rest()
      repeat("unchanged after rest")
      if reload := p.compile("reload", ResidentChange{Invalidate: true}); !reload.Loaded || reload.Output != first.Output {
        t.Fatalf("lost the report on reload: %+v", reload)
      }
      p.edit("src/other.ts", 0)
      if fixed := p.compile("fix assignment", edit); !strings.Contains(fixed.Output, "TS2318") || strings.Contains(fixed.Output, "TS2322") {
        t.Errorf("unexpected assignment repair: %q", fixed.Output)
      }
      p.edit("src/other.ts", 2)
      if reverted := p.compile("revert", edit); reverted.Output != first.Output {
        t.Errorf("lost an error on revert: %q", reverted.Output)
      }
      p.disk.write(walk, "export function walk() { return 1; }\n")
      p.compile("fix generator", ResidentChange{Complete: true, Paths: []string{walk}})
      libEdit := ResidentChange{Complete: true, Paths: []string{library}}
      p.disk.write(library, strings.Replace(residentLibrary, "interface Array", "interface MissingArray", 1))
      if early := p.compile("missing Array", libEdit); early.Checked != 0 || !strings.Contains(early.Output, "TS2318") || strings.Contains(early.Output, "TS2322") {
        t.Errorf("expected checking to stop at the global stage: %+v", early)
      }
      repeat("unchanged early error")
      p.disk.write(library, residentLibrary)
      p.compile("restore Array", libEdit)
      p.edit("src/other.ts", 0)
      if clean := p.compile("repair", edit); clean.Status != 0 {
        t.Fatal(clean.Output)
      }
      repeat("unchanged success")
    })
  }
}
