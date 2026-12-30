package driver

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionAdvanceContentUsesOverlayBackingFS verifies that AdvanceContent
// reads updated file text from the session's own overlay backing filesystem
// instead of bypassing it with DefaultFS.
//
//  1. Create an in-memory project and load an incremental session over it.
//  2. Write a conflicting sentinel value to the real OS path while writing the
//     expected updated source text to the session's memory backing FS.
//  3. Call AdvanceContent and require it to succeed and parse the text from the
//     session's backing FS rather than the OS disk.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Session.AdvanceContent on a real in-memory session and inspects the resulting Program's parsed SourceFile text.
// @evidence contracts/testing.md#independent-expectations Distinct literal source texts in memoryFS and OS disk independently distinguish which filesystem AdvanceContent read.
// @evidence contracts/testing.md#distinguishing-cases Placing a conflicting file at the same OS path proves AdvanceContent does not silently fall back to DefaultFS.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using memoryFS and t.TempDir with no subprocesses.
func TestSessionAdvanceContentUsesOverlayBackingFS(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  path := write("src/index.ts", "export const value = 1;\n")

  session := newIncrementalSession(t, root)
  defer session.Close()

  // Put a different sentinel on the real OS filesystem at the same path.
  osPath := filepath.FromSlash(path)
  if err := os.MkdirAll(filepath.Dir(osPath), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(osPath, []byte("export const value = 999;\n"), 0o600); err != nil {
    t.Fatal(err)
  }

  // Update the session's memory backing FS with the intended text.
  wantText := "export const value = 2;\n"
  write("src/index.ts", wantText)

  moved, _, _, reads, ok := session.AdvanceContent([]string{path}, "")
  if !ok || len(moved) != 1 || reads != 1 {
    t.Fatalf("AdvanceContent failed: moved=%v reads=%d ok=%v", moved, reads, ok)
  }
  sf := session.Program().SourceFile(path)
  if sf == nil {
    t.Fatal("missing src/index.ts after AdvanceContent")
  }
  if got := ast.SourceFileInputText(sf); got != wantText {
    t.Fatalf("AdvanceContent read wrong filesystem: got %q want %q", got, wantText)
  }
}
