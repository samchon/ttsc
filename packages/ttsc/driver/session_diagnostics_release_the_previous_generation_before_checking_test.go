package driver

import (
  "runtime"
  "testing"
  "weak"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestSessionDiagnosticsReleaseThePreviousGenerationBeforeChecking verifies no
// reference of a resident Session reaches the previous compiler Program, and
// the checkers it owns, once the new generation's check starts (#2134).
//
// The stored wrapper was replaced only after the report was complete, so a
// checked generation stayed live while the next one filled its own checkers.
//
//  1. Load a Session and answer, keeping only a weak pointer to its Program.
//  2. Replace the generation in place, by an import change, or by a reload that
//     borrows the parsed files.
//  3. Collect garbage between the new wrapper's construction and its query, and
//     require the previous Program to be gone.
//  4. Require the unaffected file to keep its diagnostic object, and a held
//     Program to survive the same collection.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations answer through the production diagnostic path, observed at the point where the query starts.
// @evidence contracts/testing.md#independent-expectations Reachability is the Go collector's own answer, and reuse is proven by object identity.
// @evidence contracts/testing.md#distinguishing-cases In-place, import-changing and reloaded generations release; a deliberately held Program does not, which shows the check can fail.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions the test closes; no native binary starts.
func TestSessionDiagnosticsReleaseThePreviousGenerationBeforeChecking(t *testing.T) {
  const edited = "export const edited: number = 1;\n"
  for _, c := range []struct {
    name    string
    hold    bool
    replace func(t *testing.T, root string, session *Session, write func(name, text string) string) *Session
  }{
    {"in-place edit", false, func(t *testing.T, root string, session *Session, write func(name, text string) string) *Session {
      text := "// A comment.\n" + edited
      if !session.Apply(write("src/edited.ts", text), text) {
        t.Fatal("a body edit must update in place")
      }
      return session
    }},
    {"import change", false, func(t *testing.T, root string, session *Session, write func(name, text string) string) *Session {
      text := "import \"./kept\";\n" + edited
      if session.Apply(write("src/edited.ts", text), text) {
        t.Fatal("an import edit must rebuild the Program")
      }
      return session
    }},
    {"reload", false, func(t *testing.T, root string, session *Session, write func(name, text string) string) *Session {
      write("src/added.ts", "export const added = 1;\n")
      overlay := NewOverlayFS(DefaultFS())
      loaded, _, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{
        FS: overlay, ForceNoEmit: true, IncrementalDiagnostics: true, LendFrom: session.Program(),
      })
      if err != nil || loaded == nil {
        t.Fatalf("reload: %v", err)
      }
      _ = session.Close()
      session.prog = nil
      return NewSessionFromProgram(root, overlay, loaded)
    }},
    {"held generation", true, func(t *testing.T, root string, session *Session, write func(name, text string) string) *Session {
      text := "// A comment.\n" + edited
      session.Apply(write("src/edited.ts", text), text)
      return session
    }},
  } {
    t.Run(c.name, func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
      write("src/kept.ts", "export const kept: number = \"kept\";\n")
      write("src/edited.ts", edited)
      session := newIncrementalSession(t, root)
      before := session.Program().Diagnostics()
      var held *shimcompiler.Program
      if c.hold {
        held = session.Program().TSProgram
      }
      previous := weak.Make(session.Program().TSProgram)
      session = c.replace(t, root, session, write)
      defer session.Close()
      queried, released := false, false
      session.prog.incremental.BeforeQuery = func() {
        queried = true
        runtime.GC()
        released = previous.Value() == nil
      }
      after := session.Program().Diagnostics()
      if !queried {
        t.Fatal("the generation answered without its query")
      }
      if released == c.hold {
        t.Fatalf("previous generation released=%v while held=%v", released, c.hold)
      }
      runtime.KeepAlive(held)
      if len(before) != 1 || len(after) != 1 || before[0].raw != after[0].raw {
        t.Fatalf("the unaffected file's diagnostic was not reused: %v %v", before, after)
      }
    })
  }
}
