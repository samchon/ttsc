package inputpath

import (
  "path/filepath"
  "testing"
)

// TestAbsoluteRejectsLookupChangingSpellings verifies that inputpath.Absolute
// accepts cleanable paths and rejects empty names, parent traversals, and
// trailing separators or trailing dot components.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Absolute directly on empty, parent-traversal, non-parent double-dot, trailing-separator, trailing-dot, root, and ordinary paths.
// @evidence contracts/testing.md#independent-expectations Acceptance and rejection follow the documented POSIX/Windows lookup-preservation rules of inputpath.Absolute.
// @evidence contracts/testing.md#distinguishing-cases Separates true ".." components from filenames containing ".." (like "..foo"), trailing "/" or "/." from filesystem roots, and empty names from valid relative/absolute paths.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit with zero filesystem mutations, subprocesses, or network access.
func TestAbsoluteRejectsLookupChangingSpellings(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "src", "index.ts")
  doubleDotFile := filepath.Join(root, "..keep", "file.ts")
  fsRoot := filepath.VolumeName(root) + string(filepath.Separator)

  for _, valid := range []string{file, doubleDotFile, fsRoot, "relative/file.ts"} {
    got, ok := Absolute(valid)
    want, err := filepath.Abs(valid)
    if err != nil {
      t.Fatalf("filepath.Abs(%q): %v", valid, err)
    }
    if !ok || got != want {
      t.Errorf("Absolute(%q) = (%q, %v), want (%q, true)", valid, got, ok, want)
    }
  }

  for _, invalid := range []string{
    "",
    filepath.Join(root, "a") + string(filepath.Separator) + ".." + string(filepath.Separator) + "b",
    "../outside.ts",
    file + string(filepath.Separator),
    file + string(filepath.Separator) + ".",
  } {
    if got, ok := Absolute(invalid); ok || got != "" {
      t.Errorf("Absolute(%q) = (%q, %v), want (\"\", false)", invalid, got, ok)
    }
  }
}
