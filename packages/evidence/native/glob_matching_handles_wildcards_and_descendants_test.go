package evidence

import (
  "testing"
)

/**
 * Verifies glob matching and descendant pruning handle wildcards, multi-star
 * patterns, UTF-8 runes, and Windows separators consistently.
 *
 * The glob engine gates directory traversal and file matching across every
 * Evidence population. Replacing recursive map-based DP with zero-allocation
 * backtracking and prefix pruning must preserve exact semantics for leading
 * double-stars, repeated double-stars, single-character rune wildcards, and
 * path normalization.
 *
 *  1. Check literal, single-star, multi-star, question-mark, and UTF-8 cases against matchGlobSegments.
 *  2. Check directory prefixes against couldMatchGlobBelow for leading and nested double-stars.
 *  3. Check globSet include/exclude precedence and backslash normalization.
 *
 * @evidence contracts/testing.md#behavioral-verification matchGlobSegments, couldMatchGlobBelow, and globSet are checked against concrete positive and negative path/pattern pairs covering wildcards, multi-star backtracking, UTF-8 runes, exclusions, and slash normalization.
 * @evidence contracts/testing.md#independent-expectations Each pattern, path, prefix, and expected boolean is specified as a literal test vector rather than derived from the matcher implementation.
 * @evidence contracts/testing.md#distinguishing-cases Leading double-star, repeated double-star backtracking, multi-byte UTF-8 question-mark matching, and excluded-path overrides each fail if wildcard boundaries or rune decoding regress.
 * @evidence contracts/testing.md#execution-ownership TestGlobMatchingHandlesWildcardsAndDescendants is a selectable native Go unit entry. It calls in-process glob helpers on literal strings with no filesystem, compiler Program, or external process.
 */
func TestGlobMatchingHandlesWildcardsAndDescendants(t *testing.T) {
  matchCases := []struct {
    pattern string
    path    string
    want    bool
  }{
    {"src/**/*.ts", "src/a.ts", true},
    {"src/**/*.ts", "src/a/b/c.ts", true},
    {"src/**/*.ts", "other/a.ts", false},
    {"**/a/**/b/*.ts", "a/b/x.ts", true},
    {"**/a/**/b/*.ts", "x/a/y/z/b/file.ts", true},
    {"**/a/**/b/*.ts", "x/a/y/c/file.ts", false},
    {"src/file?.ts", "src/file1.ts", true},
    {"src/file?.ts", "src/file한.ts", true},
    {"src/file?.ts", "src/file12.ts", false},
    {"docs/*-*.md", "docs/a-b-c.md", true},
    {"docs/*-*.md", "docs/abc.md", false},
    {"src/**/*.ts", `src\nested\item.ts`, true},
    {"src/**/*.ts", "././src/a.ts", true},
    {"src/a*", "src/a", true},
    {"src/파일*.ts", "src/파일1.ts", true},
    {"src/파일*.ts", "src/파이1.ts", false},
  }
  for _, tc := range matchCases {
    compiled, err := compileGlob(tc.pattern)
    if err != nil {
      t.Errorf("compileGlob(%q): %v", tc.pattern, err)
      continue
    }
    if got := matchGlobSegments(compiled.Segments, splitProjectPath(tc.path)); got != tc.want {
      t.Errorf("matchGlobSegments(%q, %q) = %v, want %v", tc.pattern, tc.path, got, tc.want)
    }
  }

  belowCases := []struct {
    pattern string
    prefix  string
    want    bool
  }{
    {"src/**/*.ts", "src", true},
    {"src/**/*.ts", "src/deep/nested", true},
    {"src/**/*.ts", "lib", false},
    {"**/contracts/*.md", "any/deep/dir", true},
    {"src/*/index.ts", "src", true},
    {"src/*/index.ts", "src/sub", true},
    {"src/*/index.ts", "src/sub/too-deep", false},
    {"src/exact/file.ts", "src/other", false},
    {"src/*.ts", "src/a.ts/deep", false},
    {"src/*.ts", "", true},
  }
  for _, tc := range belowCases {
    compiled, err := compileGlob(tc.pattern)
    if err != nil {
      t.Errorf("compileGlob(%q): %v", tc.pattern, err)
      continue
    }
    if got := couldMatchGlobBelow(compiled.Segments, splitProjectPath(tc.prefix)); got != tc.want {
      t.Errorf("couldMatchGlobBelow(%q, %q) = %v, want %v", tc.pattern, tc.prefix, got, tc.want)
    }
  }

  compiled, err := newGlobSet([]string{"src/**/*.ts", "!src/**/*.spec.ts"})
  if err != nil {
    t.Fatalf("unexpected compile error: %v", err)
  }
  if !compiled.matches(`src\app\main.ts`) {
    t.Error("expected normalized source path to match include glob")
  }
  if compiled.matches("src/app/main.spec.ts") {
    t.Error("expected excluded spec path not to match")
  }
  if !compiled.couldMatchDescendant("src/app") || compiled.couldMatchDescendant("dist/app") {
    t.Error("unexpected descendant pruning result for compiled globSet")
  }
}
