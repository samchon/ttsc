package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSkipsUnreadMixedReloads checks the reload boundary
// when only one replacement could use an old declaration (#3434).
//
//  1. Rest a fixed check with a provider, a reader and an unused module.
//  2. Edit one implementation together with 31 or 32 declaration files.
//  3. Inspect the old signature and verify the boundary and parse counts.
//  4. Break the provider, repair it and repeat the save.
//
// @evidence contracts/testing.md#behavioral-verification Resident compilation updates a real graph in memory. The prior file record reveals whether the old compiler emitted a declaration.
// @evidence contracts/testing.md#independent-expectations An unused module has no reader to protect. Only the imported value can break the assignment to number. Fresh commands supply the full diagnostic and output expectations.
// @evidence contracts/testing.md#distinguishing-cases The same single signature candidate occurs on either side of the reload boundary. A live reader requires comparison even above the limit.
// @evidence contracts/testing.md#execution-ownership Each Go subtest owns a separate in-memory project.
func TestResidentCompilationSkipsUnreadMixedReloads(t *testing.T) {
  for _, row := range []struct {
    name, source string
    count        int
    compare      bool
  }{
    {"in place", "src/other.ts", 32, true},
    {"unread", "src/other.ts", 33, false},
    {"imported", "src/value.ts", 33, true},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := openResidentProject(t, []string{"--noEmit"}, `"strict":true,"skipLibCheck":true,"declaration":false`)
      paths := []string{"/project/" + row.source}
      for i := 1; i < row.count; i++ {
        path := fmt.Sprintf("/project/src/module%d.d.ts", i)
        p.disk.write(path, "export declare const n: number;\n")
        paths = append(paths, path)
      }
      p.compile("first", ResidentChange{})
      p.host.Rest()
      old := CompilationFileInfo(p.host, paths[0])
      if old == nil || old.Signature() != old.Version() {
        t.Fatal("expected an initial text hash")
      }
      p.edit(row.source, 1)
      for _, path := range paths[1:] {
        p.disk.write(path, "export declare const n: string;\n")
      }
      result := p.compile("mixed edit", ResidentChange{Complete: true, Paths: paths})
      if result.Loaded != (row.count > 32) || result.Parsed != row.count || result.Status != 0 {
        t.Fatalf("unexpected mixed edit: %+v", result)
      }
      if compared := old.Signature() != old.Version(); compared != row.compare {
        t.Errorf("%s: old declaration compared=%v", row.name, compared)
      }
      edit := ResidentChange{Complete: true, Paths: []string{p.edit("src/value.ts", 2)}}
      if bad := p.compile("break", edit); !strings.Contains(bad.Output, "TS2322") {
        t.Errorf("reader missed the change: %q", bad.Output)
      }
      p.edit("src/value.ts", 0)
      p.compile("repair", edit)
      if same := p.compile("same", edit); same.Checked != 0 || same.Parsed != 0 {
        t.Errorf("repeated save did work: %+v", same)
      }
    })
  }
}
