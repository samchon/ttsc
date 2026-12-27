package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// Verifies that a replaced reader with no pending signature cannot make an
// isolated provider require an old declaration on reload (#3524).
//
//  1. Give the reader a declaration signature or use a declaration file.
//  2. Rest, then edit the reader, provider and independent modules.
//  3. Check the prior signatures on either side of the reload limit.
//  4. Break and repair the provider behind an implementation reader.
//
// @evidence contracts/testing.md#behavioral-verification The resident host updates a real import graph. The old provider record reveals whether its declaration was emitted.
// @evidence contracts/testing.md#independent-expectations Only a surviving import or a global effect needs the prior declaration on a large reload. A string violates the reader's number annotation. Fresh commands check all reports.
// @evidence contracts/testing.md#distinguishing-cases The replaced reader has a stored signature or uses its text version by definition. Each can have an outside reader. The in-place limit and a global augmentation retain comparisons. TestResidentCompilationSkipsIsolatedSignatures covers cycles.
// @evidence contracts/testing.md#execution-ownership Each Go subtest owns a resident compiler and an in-memory disk. No process starts.
func TestResidentCompilationTracesReplacedReaders(t *testing.T) {
  for _, row := range []struct {
    name                         string
    count                        int
    declaration, outside, global bool
  }{
    {name: "in place", count: 32},
    {name: "isolated", count: 33},
    {name: "surviving reader", count: 33, outside: true},
    {name: "isolated declaration", count: 33, declaration: true},
    {name: "read declaration", count: 33, declaration: true, outside: true},
    {name: "global declaration", count: 33, declaration: true, global: true},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := newResidentProject(t, []string{"--noEmit"})
      p.configure(`"strict":true,"skipLibCheck":true,"declaration":false`)
      const root = "/project/src/"
      provider := p.edit("src/value.ts", 0)
      p.edit("src/other.ts", 0)
      reader := root + "reader.ts"
      body := "export const read: number = value;"
      if row.declaration {
        reader = root + "reader.d.ts"
        body = "export declare const read: typeof value;"
        if row.global {
          body += " declare global { const shared: typeof value; }"
        }
      }
      source := "import { value } from './value'; " + body + "\n"
      p.disk.write(reader, source)
      if row.outside {
        p.disk.write(root+"outside.ts", "import { read } from './reader'; export const n: number = read;\n")
      }
      paths := []string{provider, reader}
      for i := 2; i < row.count; i++ {
        path := fmt.Sprintf("%sleaf%d.ts", root, i)
        paths = append(paths, path)
        p.disk.write(path, "export const x: number = 0;\n")
      }
      if first := p.compile("initial", ResidentChange{}); first.Status != 0 {
        t.Fatal(first.Output)
      }
      if !row.declaration {
        p.disk.write(reader, source+"\n")
        p.compile("record reader signature", ResidentChange{Complete: true, Paths: []string{reader}})
      }
      p.host.Rest()
      old := CompilationFileInfo(p.host, provider)
      bridge := CompilationFileInfo(p.host, reader)
      if old == nil || old.Signature() != old.Version() || bridge == nil ||
        bridge.Signature() == "" || (bridge.Signature() == bridge.Version()) != row.declaration {
        t.Fatal("expected a provider text hash and a reader with no pending signature")
      }
      signature := bridge.Signature()
      p.edit("src/value.ts", 1)
      p.disk.write(reader, source+"\n\n")
      for _, path := range paths[2:] {
        p.disk.write(path, "export const x: number = 1;\n")
      }
      result := p.compile("batch", ResidentChange{Complete: true, Paths: paths})
      if result.Loaded != (row.count > 32) || result.Parsed != row.count || result.Status != 0 {
        t.Fatalf("unexpected batch: %+v", result)
      }
      if bridge.Signature() != signature {
        t.Error("replaced the reader's stored signature")
      }
      if row.count <= 32 || row.outside || row.global {
        if old.Signature() == old.Version() {
          t.Error("lost a required provider comparison")
        }
      } else if old.Signature() != old.Version() {
        t.Error("compared the isolated provider through a replaced reader")
      }
      if !row.declaration {
        edit := ResidentChange{Complete: true, Paths: []string{p.edit("src/value.ts", 2)}}
        if bad := p.compile("break", edit); !strings.Contains(bad.Output, "TS2322") {
          t.Errorf("the changed reader missed a string: %q", bad.Output)
        }
        p.edit("src/value.ts", 0)
        p.compile("repair", edit)
      }
    })
  }
}
