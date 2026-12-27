package driver

import (
  "fmt"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestSessionPlansLargeBatches verifies that a session goes straight to the
// final generation when changes exceed the copy budget (samchon/ttsc#3147).
//
//  1. Hold 65 modules and count compiler hosts for the project.
//  2. Change 64, overwriting a transient change to the last member.
//  3. Change all 65 and verify each final source and the construction count.
//  4. Repeat the same edits without constructing a host.
//
// @evidence contracts/testing.md#behavioral-verification The compiler host wrapper counts generations inside ApplyAll. SourceText checks the installed trees.
// @evidence contracts/testing.md#independent-expectations Independent body edits keep the graph. Exactly 64 can advance incrementally. The 65th requires one full load and makes all earlier copies redundant.
// @evidence contracts/testing.md#distinguishing-cases The same path occurs with different intermediate and final texts. Only the final value can move the batch over the limit.
// @evidence contracts/testing.md#execution-ownership An isolated memory disk and project registration serve one session. Cleanup releases both.
func TestSessionPlansLargeBatches(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const initial = "export const value = 0;"
  edits := make([]SessionEdit, 65)
  for i := range edits {
    path := write(fmt.Sprintf("src/member%d.ts", i), initial)
    edits[i] = SessionEdit{Path: path, Content: "export const value = 1;"}
  }
  hosts := 0
  libraryfixture.Use(t, root, func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    hosts++
    return libraryfixture.Share(host)
  })
  session := newIncrementalSession(t, root)
  defer session.Close()
  check := func(label string, batch []SessionEdit, generations, reloads int) {
    t.Helper()
    hosts = 0
    updates, loads := session.ApplyAll(batch)
    if loads != reloads || updates != len(batch)-reloads {
      t.Errorf("%s updates=%d loads=%d", label, updates, loads)
    }
    if hosts != generations {
      t.Errorf("%s created %d driver hosts, want %d", label, hosts, generations)
    }
    for _, edit := range edits {
      if got, ok := session.SourceText(edit.Path); !ok || got != edit.Content {
        t.Errorf("%s got %q for %s, want %q", label, got, edit.Path, edit.Content)
      }
    }
  }
  transient := edits[64]
  edits[64].Content = initial
  check("boundary", append([]SessionEdit{transient}, edits...), 64, 0)
  for i := range edits {
    edits[i].Content = "export const value = 2;"
  }
  check("burst", edits, 1, 1)
  check("repeat", edits, 0, 0)
}
