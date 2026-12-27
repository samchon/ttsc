package compiler_test

import (
  "fmt"
  "slices"
  "strings"
  "testing"
  "unsafe"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSharesLargeBatchReadings verifies that edit order
// cannot make a reload retain duplicate unchanged source bytes (#3411).
//
//  1. Change 33 modules and save independent copies of 128 others.
//  2. Deliver the edits first or last, then a further edit and repeated names.
//  3. Inspect the readings before a config reload and check the loaded texts.
//
// @evidence contracts/testing.md#behavioral-verification The resident host collects readings for a config reload and compiles the same batch against a counted disk.
// @evidence contracts/testing.md#independent-expectations Each unchanged save has distinct storage. Only the 34 authored edits need new parses. Pointer equality checks retained storage, not process memory.
// @evidence contracts/testing.md#distinguishing-cases The first 33 changes cross the replacement limit. The last edit must survive even when it follows both the limit and many equal saves.
// @evidence contracts/testing.md#execution-ownership Both orders run in process with their own resident project and disk. Every observed string stays live during comparison.
func TestResidentCompilationSharesLargeBatchReadings(t *testing.T) {
  original := "export const n = 0; //" + strings.Repeat("x", 8192) + "\n"
  edited := strings.Replace(original, "= 0", "= 1", 1)
  for _, editsFirst := range []bool{true, false} {
    t.Run(fmt.Sprintf("editsFirst=%t", editsFirst), func(t *testing.T) {
      p := newResidentProject(t, []string{"--noEmit"})
      config := p.configure(`"strict":true`)
      edits, saves := make([]string, 33), make([]string, 128)
      for i := range edits {
        edits[i] = fmt.Sprintf("/project/src/edit%d.ts", i)
      }
      for i := range saves {
        saves[i] = fmt.Sprintf("/project/src/save%d.ts", i)
      }
      const last = "/project/src/last.ts"
      sources := slices.Concat(edits, saves, []string{last})
      for _, name := range sources {
        p.disk.write(name, strings.Clone(original))
      }
      if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
        t.Fatalf("initial compile: %+v", result)
      }
      for _, name := range saves {
        p.disk.write(name, strings.Clone(original))
      }
      for _, name := range append(edits, last) {
        p.disk.write(name, edited)
      }
      first, second := edits, saves
      if !editsFirst {
        first, second = second, first
      }
      paths := slices.Concat(first, second, []string{last, last, saves[0], config})
      once := func() {
        t.Helper()
        reads := make(map[string]int)
        for _, action := range p.disk.asked {
          if name, ok := strings.CutPrefix(action, "read "); ok {
            reads[name]++
          }
        }
        for _, name := range sources {
          if reads[name] != 1 {
            t.Fatalf("read %s %d times", name, reads[name])
          }
        }
      }
      p.disk.asked = nil
      texts := ObservationsBeforeReload(p.host, paths)
      once()
      copies := 0
      for _, name := range sources {
        held := p.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(name))
        disk := p.disk.files[name].text
        if held == nil || texts[name] != disk || unsafe.StringData(disk) == unsafe.StringData(held.Text()) {
          t.Fatalf("missing or invalid reading for %s", name)
        }
        if disk == original && unsafe.StringData(texts[name]) != unsafe.StringData(held.Text()) {
          copies++
        }
      }
      if copies != 0 {
        t.Errorf("large batch retained %d duplicate source strings", copies)
      }
      p.disk.asked = nil
      result := p.host.Compile(ResidentChange{Complete: true, Paths: paths})
      if result.Declined || result.Status != 0 || !result.Loaded || result.Parsed != len(edits)+1 {
        t.Fatalf("reload: %+v", result)
      }
      once()
      for _, name := range sources {
        file := p.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(name))
        if file == nil || file.Text() != p.disk.files[name].text {
          t.Errorf("stale reload for %s", name)
        }
      }
    })
  }
}
