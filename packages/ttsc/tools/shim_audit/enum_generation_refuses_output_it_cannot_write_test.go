package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestEnumGenerationRefusesOutputItCannotWrite verifies generation ends with the
// reason when its source is no Go, its folder is absent or a bridge is broken.
//
// Source that the formatter refuses does not compile either. Written, it would
// replace the public constants of a bridge with a build error (#3808).
//
//  1. Generate into a folder whose name is no package name, and require that
//     nothing was written.
//  2. Generate into a folder that does not exist.
//  3. Generate beside a source that does not parse.
//
// @evidence contracts/testing.md#behavioral-verification Runs the generator over real folders and looks for the file it must not write.
// @evidence contracts/testing.md#independent-expectations Go's grammar forbids the authored package name, and the reason of each refusal is written in the case.
// @evidence contracts/testing.md#distinguishing-cases The refused source has a writable folder, so only the formatter's answer can keep the file away. The absent folder has valid source.
// @evidence contracts/testing.md#execution-ownership The Go unit works on authored findings and files of its own temporary folder.
func TestEnumGenerationRefusesOutputItCannotWrite(t *testing.T) {
  root := t.TempDir()
  if err := os.Mkdir(filepath.Join(root, "bad-name"), 0o755); err != nil {
    t.Fatal(err)
  }
  gap := func(pkg string) []finding { return []finding{{"ENUM", pkg, "Mode", ""}} }
  err := runFix(gap("bad-name"), root)
  if text, readErr := os.ReadFile(filepath.Join(root, "bad-name", "enums_gen.go")); readErr == nil {
    t.Fatalf("refused source was written:\n%s", text)
  }
  if err == nil || !strings.Contains(err.Error(), "format ") {
    t.Errorf("refused source returned %v", err)
  }
  if err := runFix(gap("scanner"), root); err == nil || !strings.Contains(err.Error(), "enums_gen.go") {
    t.Errorf("an absent folder returned %v", err)
  }
  if err := os.Mkdir(filepath.Join(root, "core"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "core", "shim.go"), []byte("package core\nfunc {\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := runFix(gap("core"), root); err == nil || !strings.Contains(err.Error(), "shim.go") {
    t.Errorf("a bridge that does not parse returned %v", err)
  }
}
