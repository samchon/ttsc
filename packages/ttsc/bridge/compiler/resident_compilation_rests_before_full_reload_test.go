package compiler_test

import (
  "fmt"
  "runtime"
  "sync"
  "testing"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRestsBeforeFullReload verifies a new parse no longer
// overlaps the checkers of a fully replaced private check (#3307).
//
//  1. Check a project large enough to reload. Hold its Program weakly.
//  2. Report every implementation. Leave one text unchanged in one case.
//  3. Collect during the reload's library read and inspect the weak pointer.
//  4. Check the parse count, rest the new generation and edit it again.
//
// @evidence contracts/testing.md#behavioral-verification The in-memory disk observes reachability while the real compiler constructs a replacement. A fresh command verifies every answer.
// @evidence contracts/testing.md#independent-expectations A full replacement has no old check to reuse. The unchanged library still supplies its parse. The weak pointer measures reachability, not RSS.
// @evidence contracts/testing.md#distinguishing-cases Partial replacement, a checked library and incremental state retain the prior Program. An already rested host needs no second exchange.
// @evidence contracts/testing.md#execution-ownership A Go unit owns the resident host, observation and in-memory disk. No real watch or child process runs.
func TestResidentCompilationRestsBeforeFullReload(t *testing.T) {
  const plain = `"strict":true,"skipLibCheck":true`
  for _, row := range []struct {
    name, options string
    keep, rested  bool
    release       bool
  }{
    {name: "all", options: plain, release: true},
    {name: "equal save", options: plain, keep: true},
    {name: "already rested", options: plain, rested: true},
    {name: "checked library", options: `"strict":true`},
    {name: "incremental", options: plain + `,"incremental":true`},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := newResidentProject(t, []string{"--noEmit"})
      p.configure(row.options)
      disk := &reloadDisk{residentDisk: p.disk}
      p.options.FS = disk
      p.host = NewResidentCompilation(p.options)
      paths := make([]string, 34)
      for index := range paths {
        paths[index] = fmt.Sprintf("/project/src/m%d.ts", index)
        p.disk.write(paths[index], "export const n: number = 0;\n")
      }
      p.compile("first", ResidentChange{})
      if row.rested {
        p.host.Rest()
      }
      previous := weak.Make(p.program())
      parsed := len(paths)
      if row.keep {
        parsed--
      }
      for _, name := range paths[:parsed] {
        p.disk.write(name, "export const n: number = 1;\n")
      }
      var once sync.Once
      var observed, released bool
      disk.onLibrary = func() {
        once.Do(func() {
          runtime.GC()
          observed, released = true, previous.Value() == nil
        })
      }
      result := p.compile("reload", ResidentChange{Complete: true, Paths: paths})
      disk.onLibrary = nil
      if !observed || !result.Loaded || result.Parsed != parsed {
        t.Fatalf("observed=%v loaded=%v parsed=%d want=%d", observed, result.Loaded, result.Parsed, parsed)
      }
      if row.release && !released {
        t.Error("previous checkers survived into the replacement load")
      } else if !row.release && released {
        t.Error("replaced a Program still needed for the load")
      }
      current := p.program()
      p.host.Rest()
      if current == p.program() {
        t.Error("the new generation could not rest")
      }
      p.disk.write(paths[0], "export const n: number = false;\n")
      if edit := p.compile("after rest", ResidentChange{Complete: true, Paths: paths[:1]}); edit.Status == 0 || edit.Parsed != 1 {
        t.Errorf("after rest: %+v", edit)
      }
    })
  }
}

type reloadDisk struct {
  *residentDisk
  onLibrary func()
}

func (d *reloadDisk) ReadFile(name tspath.RootedFilePath) (string, bool) {
  if d.onLibrary != nil && name.AsString() == "/project/src/library.d.ts" {
    d.onLibrary()
  }
  return d.residentDisk.ReadFile(name)
}
