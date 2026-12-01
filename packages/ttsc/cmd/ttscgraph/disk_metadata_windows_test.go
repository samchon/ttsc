//go:build windows

package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestDiskMetadataReadsPathsBeyondTheOrdinaryLimit verifies a path too long for
// an ordinary call is spelled in its extended-length form, and that the form
// reaches what os.ReadFile reaches (samchon/ttsc#1975).
//
// A host without long path support reports such a path as missing. The session
// would then keep an existing input as absent, where it used to read it.
//
//  1. Spell a short path, a long path with either separator, a long UNC path, a
//     device path and an extended path, and compare each authored form.
//  2. Create a file beyond the limit and expect its metadata, and expect its
//     absent sibling to be missing.
//
// @evidence contracts/testing.md#behavioral-verification extendedPath spells each form, and readDiskMetadata observes a real file beyond the limit.
// @evidence contracts/testing.md#independent-expectations The documented Win32 extended-length grammar fixes each authored spelling, and the created file fixes presence and absence.
// @evidence contracts/testing.md#distinguishing-cases Short, long, UNC, device and already extended paths, and a present and an absent file, are separate rows.
// @evidence contracts/testing.md#execution-ownership Go unit test on Windows: it runs in process. A host without long path support is not reproduced; the spelling rows stand for it.
func TestDiskMetadataReadsPathsBeyondTheOrdinaryLimit(t *testing.T) {
  long := strings.Repeat("a", 250)
  for path, expected := range map[string]string{
    `C:\short`:               `C:\short`,
    `C:\` + long:             `\\?\C:\` + long,
    `C:/x/` + long:           `\\?\C:\x\` + long,
    `\\server\share\` + long: `\\?\UNC\server\share\` + long,
    `\\.\` + long:            `\\.\` + long,
    `\\?\C:\` + long:         `\\?\C:\` + long,
    long:                     long,
  } {
    if actual := extendedPath(path); actual != expected {
      t.Fatalf("extendedPath(%q) = %q, want %q", path, actual, expected)
    }
  }

  directory := t.TempDir()
  for len(directory) < 300 {
    directory = filepath.Join(directory, strings.Repeat("d", 40))
  }
  if err := os.MkdirAll(directory, 0o755); err != nil {
    t.Fatal(err)
  }
  file := filepath.Join(directory, "index.d.ts")
  if err := os.WriteFile(file, []byte("export {};\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if metadata := readDiskMetadata(file); metadata.status != diskFile || metadata.size != 11 {
    t.Fatalf("a long path's metadata = %+v", metadata)
  }
  if status := readDiskMetadata(filepath.Join(directory, "absent.d.ts")).status; status != diskMissing {
    t.Fatalf("an absent long path's status = %d", status)
  }
}
