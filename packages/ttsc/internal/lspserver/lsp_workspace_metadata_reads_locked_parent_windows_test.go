package lspserver

import (
  "os"
  "path/filepath"
  "testing"

  "golang.org/x/sys/windows"
)

// TestLSPWorkspaceMetadataReadsLockedParent checks the Windows stat fallback
// while the file is held open without data sharing.
//
//  1. Observe the authored file.
//  2. Hold it with an exclusive native handle.
//  3. Match that metadata using only the parent's named directory entry.
//
// @evidence contracts/testing.md#behavioral-verification The named parent query returns the locked file's real identity, size and timestamps and agrees with the wire comparison.
// @evidence contracts/testing.md#independent-expectations The metadata is read from the file's own handle before a separate Windows handle owns the lock. The fixture's literal bytes establish its size independently.
// @evidence contracts/testing.md#distinguishing-cases An exclusive data handle need not block FILE_READ_ATTRIBUTES on every filesystem, so the fallback is exercised directly. The target and its neighbor differ.
// @evidence contracts/testing.md#execution-ownership The test closes its owned handle before the temporary directory is released.
func TestLSPWorkspaceMetadataReadsLockedParent(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "go-env")
  neighbor := filepath.Join(root, "go-env-other")
  if err := os.WriteFile(file, []byte("bytes"), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(neighbor, []byte("other bytes"), 0o600); err != nil {
    t.Fatal(err)
  }
  wire := observeWorkspaceFile(t, file, "stat", "")
  pointer, err := windows.UTF16PtrFromString(file)
  if err != nil {
    t.Fatal(err)
  }
  handle, err := windows.CreateFile(pointer, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0)
  if err != nil {
    t.Fatal(err)
  }
  defer windows.CloseHandle(handle)
  input, err := newPluginWorkspaceFile(wire)
  if err != nil {
    t.Fatal(err)
  }
  observed, ok := windowsWorkspaceParentMetadata(workspaceWindowsPath(file))
  if !ok || observed.size != 5 || !input.matchesWindowsMetadata(observed) {
    t.Fatalf("parent metadata = %#v, ok = %t; observed = %#v", observed, ok, wire)
  }
  other, ok := windowsWorkspaceParentMetadata(workspaceWindowsPath(neighbor))
  if !ok || input.matchesWindowsMetadata(other) {
    t.Fatal("the neighboring entry passed the target's proof")
  }
}
