package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSkipsUnreadSignatures checks which old declarations
// a partial reload needs after the compiler gives up its checkers (#3428).
//
//  1. Keep the readers of an import and a global unchanged. Rest the host.
//  2. Edit both providers and enough unrelated modules to cross the reload
//     boundary. Inspect the previous generation's signature records.
//  3. Break both types, repair them and save again without changing a byte.
//
// @evidence contracts/testing.md#behavioral-verification Compile runs the resident update over real source texts. The previous FileInfo records expose comparisons after rest.
// @evidence contracts/testing.md#independent-expectations The two readers require numbers. Each rejects a string. An unread module has no reader to protect and keeps its old text hash in a large fixed check. Fresh compiler commands check every answer.
// @evidence contracts/testing.md#distinguishing-cases Compare 32 and 33 replacements, an import and a global, plus commands with outputs or build information.
// @evidence contracts/testing.md#execution-ownership Each subtest owns its in-memory disk and runs compiler commands in process.
func TestResidentCompilationSkipsUnreadSignatures(t *testing.T) {
  const plain = `"strict":true,"skipLibCheck":true,"declaration":false,"moduleDetection":"legacy"`
  for _, row := range []struct {
    name, options string
    count         int
    emit, skip    bool
  }{
    {name: "in place", options: plain, count: 32},
    {name: "reload", options: plain, count: 33, skip: true},
    {name: "output", options: plain, count: 33, emit: true},
    {name: "build info", options: plain + `,"incremental":true`, count: 33},
  } {
    t.Run(row.name, func(t *testing.T) {
      var args []string
      if !row.emit {
        args = []string{"--noEmit"}
      }
      p := openResidentProject(t, args, row.options)
      p.edit("src/uses.ts", 0)
      const global = "/project/src/global.ts"
      p.disk.write(global, "const shared: number = 0;\n")
      paths := []string{"/project/src/value.ts", global}
      for i := range row.count - 2 {
        path := fmt.Sprintf("/project/src/leaf%d.ts", i)
        p.disk.write(path, "export const x: number = 0;\n")
        paths = append(paths, path)
      }
      p.compile("first", ResidentChange{})
      p.host.Rest()
      var compared []func() bool
      for _, path := range paths {
        info := CompilationFileInfo(p.host, path)
        if info == nil {
          t.Fatalf("missing old record for %s", path)
        }
        compared = append(compared, func() bool { return info.Signature() != info.Version() })
      }
      p.edit("src/value.ts", 1)
      p.disk.write(global, "const shared: number = 1;\n")
      for _, path := range paths[2:] {
        p.disk.write(path, "export const x: number = 1;\n")
      }
      result := p.compile("bodies", ResidentChange{Complete: true, Paths: paths})
      if result.Status != 0 || result.Loaded != (row.count > 32) {
        t.Errorf("loaded=%v status=%d", result.Loaded, result.Status)
      }
      if !compared[0]() || !compared[1]() {
        t.Error("missing comparison for an imported or global declaration")
      }
      for i, changed := range compared[2:] {
        if changed() == row.skip {
          t.Errorf("unexpected old declaration work for unread module %d", i)
          break
        }
      }
      change := ResidentChange{Complete: true, Paths: paths[:2]}
      p.edit("src/value.ts", 2)
      p.disk.write(global, "const shared: string = 'bad';\n")
      if bad := p.compile("errors", change); strings.Count(bad.Output, "TS2322") != 2 {
        t.Errorf("expected both readers to fail, got %q", bad.Output)
      }
      p.edit("src/value.ts", 0)
      p.disk.write(global, "const shared: number = 0;\n")
      if repair := p.compile("repair", change); repair.Status != 0 {
        t.Error(repair.Output)
      }
      if same := p.compile("same", change); same.Checked != 0 || same.Parsed != 0 {
        t.Errorf("equal save checked %d and parsed %d", same.Checked, same.Parsed)
      }
      if row.skip {
        // The next graph can give an unread module its first reader.
        const reader = "/project/src/reader.ts"
        p.disk.write(reader, "import { x } from './leaf0'; export const read: number = x;\n")
        p.compile("first reader", ResidentChange{Complete: true, Paths: []string{reader}})
        p.disk.write(paths[2], "export const x: string = 'changed';\n")
        next := p.compile("new dependency", ResidentChange{Complete: true, Paths: paths[2:3]})
        if strings.Count(next.Output, "TS2322") != 1 {
          t.Errorf("new reader missed a type change: %q", next.Output)
        }
      }
    })
  }
}
