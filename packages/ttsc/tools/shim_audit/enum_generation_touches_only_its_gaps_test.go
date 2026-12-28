package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestEnumGenerationTouchesOnlyItsGaps verifies generation keeps the output of a
// family that is complete through it.
//
// The generated constants of a closed family are its only public members, so
// removing the file because nothing is missing would withdraw them.
//
//  1. Generate nothing for a family that authored and generated constants close.
//  2. Name the package of a bridge without sources by its folder.
//
// @evidence contracts/testing.md#behavioral-verification Runs the generator over real bridge files and reads what is left of them.
// @evidence contracts/testing.md#independent-expectations The kept text and the package clause are written in the case.
// @evidence contracts/testing.md#distinguishing-cases A closed family contrasts with a gap, and a bridge with sources with one that has none.
// @evidence contracts/testing.md#execution-ownership The Go unit works on authored findings and files of its own temporary folder.
func TestEnumGenerationTouchesOnlyItsGaps(t *testing.T) {
  const header = "package core\nimport innercore \"github.com/microsoft/TypeScript/tsc/internal/core\"\n"
  const generated = header + "const Second = innercore.Second\n"
  root := t.TempDir()
  writeSource(t, root, "core/shim.go", header+"const First = innercore.First\nconst Own = 1\nconst Copy = First\n")
  output := writeSource(t, root, "core/enums_gen.go", generated)
  writeSource(t, root, "vfs/osvfs/README.md", "No source yet.\n")
  if err := runFix(nil, root); err != nil {
    t.Fatal(err)
  }
  if text, err := os.ReadFile(output); err != nil || string(text) != generated {
    t.Errorf("a closed family holds %q (%v)", text, err)
  }
  if err := runFix([]finding{{"ENUM", "vfs/osvfs", "Mode", ""}}, root); err != nil {
    t.Fatal(err)
  }
  text, err := os.ReadFile(filepath.Join(root, "vfs", "osvfs", "enums_gen.go"))
  if err != nil || !strings.Contains(string(text), "\npackage osvfs\n") || !strings.Contains(string(text), "\n  Mode = innerosvfs.Mode\n") {
    t.Errorf("a bridge without sources holds (%v)\n%s", err, text)
  }
}
