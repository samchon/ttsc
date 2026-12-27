package driver

import (
  "fmt"
  "strings"
  "testing"
  "unsafe"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionSharesEqualBuffers verifies that equal saves keep one source
// string across the parsed file, overlay and compilation snapshot (#3249).
//
//  1. Save separately allocated copies of one and then 65 parsed sources.
//  2. Overwrite a repeated key and change only a byte order mark.
//  3. Advance over an equal file and a changed file with and without a
//     compilation snapshot. Compare the stored strings with the parsed input.
//
// @evidence contracts/testing.md#behavioral-verification ApplyAll and AdvanceContent exercise the production comparison and installation paths. The test inspects the actual retained strings.
// @evidence contracts/testing.md#independent-expectations Authored text determines the final override. Equal nonempty strings share storage exactly when their first bytes have the same address.
// @evidence contracts/testing.md#distinguishing-cases Separate copies expose duplicate retention. Repeated paths, a changed body and a BOM-only edit expose replacing the final bytes with an earlier value.
// @evidence contracts/testing.md#execution-ownership The test owns the temporary sources, invocations and sessions. It starts no host.
func TestSessionSharesEqualBuffers(t *testing.T) {
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const original = "export const value = 1;\n"
  const changed = "export const value = 2;\n"
  edits := make([]SessionEdit, 65)
  for i := range edits {
    edits[i] = SessionEdit{Path: write(fmt.Sprintf("src/member%d.ts", i), original), Content: strings.Clone(original)}
  }
  left, right := edits[0].Path, edits[1].Path
  check := func(s *Session, path string) {
    t.Helper()
    file := s.sourceFile(path)
    if file == nil || ast.SourceFileInputText(file) != original {
      t.Fatalf("lost original source at %s", path)
    }
    parsed := ast.SourceFileInputText(file)
    if stored, ok := s.overlay.Get(path); !ok || stored != parsed || unsafe.StringData(stored) != unsafe.StringData(parsed) {
      t.Errorf("overlay retained a second copy of %s", path)
    }
    if snapshot := s.prog.compilationSnapshot; snapshot != nil {
      if stored, ok := snapshot.ReadFile(file.FileName()); !ok || unsafe.StringData(stored) != unsafe.StringData(parsed) {
        t.Errorf("snapshot retained a second copy of %s", path)
      }
    }
  }
  session := newIncrementalSession(t, root)
  defer session.Close()
  for _, size := range []int{1, 65} {
    if updates, loads := session.ApplyAll(edits[:size]); updates != size || loads != 0 {
      t.Fatalf("batch of %d: %d updates, %d loads", size, updates, loads)
    }
    for _, edit := range edits[:size] {
      check(session, edit.Path)
    }
  }
  session.ApplyAll([]SessionEdit{{Path: left, Content: original}, {Path: left, Content: changed}})
  if stored, _ := session.overlay.Get(left); stored != changed || session.sourceFile(left).Text() != changed {
    t.Error("the earlier copy replaced the final edit")
  }
  session.Apply(right, "\ufeff"+original)
  if stored, _ := session.overlay.Get(right); stored != "\ufeff"+original {
    t.Error("lost the caller's byte order mark")
  }

  documents := residentFixtureWriter(t, t.TempDir())
  document := func(id string) string {
    return documents(id+".json", `{"version":1,"id":"`+id+`","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  }
  for _, captured := range []bool{false, true} {
    next := ""
    if captured {
      t.Setenv("TTSC_COMPILATION_SNAPSHOT", document("first"))
      next = document("second")
    }
    write("src/member1.ts", original)
    resident := newIncrementalSession(t, root)
    defer resident.Close()
    write("src/member1.ts", changed)
    _, updates, loads, reads, ok := resident.AdvanceContent([]string{left, right, left}, next)
    if !ok || reads != 2 || updates != 2 || loads != 0 || (resident.prog.compilationSnapshot != nil) != captured {
      t.Fatalf("snapshot=%t accepted=%t reads=%d updates=%d loads=%d", captured, ok, reads, updates, loads)
    }
    check(resident, left)
    if stored, _ := resident.overlay.Get(right); stored != changed || resident.sourceFile(right).Text() != changed {
      t.Error("the edited member retained old text")
    }
  }
}
