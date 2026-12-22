package linthost

import (
  "path/filepath"
  "testing"
)

// TestMatchAnyPatternAcceptsNativeAndSlashSeparators verifies that a file
// name spelled with the OS-native separator and one spelled with forward
// slashes both match the same slash-normalized ignore glob.
//
// The engine hands ResolveRules absolute paths whose separator depends on the
// producer: tsgo file names arrive slash-normalized while config discovery
// and LSP conversions produce `filepath.Join`-built native paths (backslashes
// on Windows). matchAnyPattern normalizes both sides via `filepath.ToSlash`
// before matching. Comparing raw separators can miss slash-delimited patterns
// on Windows; this case checks its authored glob and host-native spellings.
//
//  1. Build the same ignored file path once with filepath.Join (native) and
//     once with forward slashes.
//  2. Match both spellings, plus a non-ignored sibling in both spellings.
//  3. Assert the ignored file matches in either spelling and the sibling
//     matches in neither.
//  4. Match a bare name beside, below and outside the base, and ask which
//     patterns could match a stored name in another case.
//
// @evidence contracts/testing.md#behavioral-verification matchAnyPattern accepts the generated .next path and rejects a src sibling in both native and slash-normalized spellings.
// @evidence contracts/testing.md#independent-expectations The authored .next glob must match directory segments consistently regardless of a producer using native separators; literal generated versus src paths independently establish the predicates.
// @evidence contracts/testing.md#distinguishing-cases Owns two producer spellings and adjacent unignored source; on Linux those spellings coincide, so Windows-specific normalization is not certified by that run alone.
// @evidence contracts/testing.md#execution-ownership This discoverable Go entry owns the case described above. Direct matchAnyPattern calls observe four authored host-native/slash path spellings in the shared Go process; no file contents, installed consumer or child host are needed, and distinct Windows separators remain a host-specific limitation.
func TestMatchAnyPatternAcceptsNativeAndSlashSeparators(t *testing.T) {
  base := filepath.Join(string(filepath.Separator), "project")
  patterns := []string{".next/**/*.ts"}
  ignoredNative := filepath.Join(base, ".next", "types", "validator.ts")
  ignoredSlash := filepath.ToSlash(ignoredNative)
  sourceNative := filepath.Join(base, "src", "main.ts")
  sourceSlash := filepath.ToSlash(sourceNative)

  for _, file := range []string{ignoredNative, ignoredSlash} {
    if !matchAnyPattern(base, patterns, file) {
      t.Errorf("matchAnyPattern(%q): ignored file must match", file)
    }
  }
  for _, file := range []string{sourceNative, sourceSlash} {
    if matchAnyPattern(base, patterns, file) {
      t.Errorf("matchAnyPattern(%q): source file must not match", file)
    }
  }

  // A bare name matches at any depth, but never outside the base.
  above := filepath.Dir(base)
  for file, want := range map[string]bool{
    filepath.Join(base, "a.ts"):                true,
    filepath.Join(base, "..generated", "a.ts"): true,
    filepath.Join(above, "a.ts"):               false,
    filepath.Join(above, "other", "a.ts"):      false,
    filepath.Join(above, "projects", "a.ts"):   false,
    // Another drive on Windows, a relative path elsewhere.
    "Q:/other/a.ts": false,
  } {
    if got := matchAnyPattern(base, []string{"*.ts"}, file); got != want {
      t.Errorf("matchAnyPattern(%q) = %t, want %t", file, got, want)
    }
  }

  // Only a pattern that could match in another case asks for the stored names.
  for pattern, want := range map[string]bool{
    "Src/Directory/**": true,
    "Src/Other/**":     false,
    "INDEX.ts":         true,
    "src/[a-z]*/**":    true,
    "src/\u00c9/**":    true,
  } {
    if got := mayMatchStoredCase([]string{pattern}, "src/directory/index.ts"); got != want {
      t.Errorf("mayMatchStoredCase(%q) = %t, want %t", pattern, got, want)
    }
  }
}
