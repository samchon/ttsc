package linthost

import (
  "reflect"
  "testing"
)

// TestBoundaryPatternsCountDirectories verifies that a `**` segment stands for
// any number of directories, and that no other wildcard crosses one.
//
//  1. Match each pattern against paths with none, one and two directories.
//  2. Require exactly the paths that the glob syntax admits.
//
// @evidence contracts/testing.md#behavioral-verification boundaryPatternMatch answers for each authored pattern and path.
// @evidence contracts/testing.md#independent-expectations The glob syntax decides each authored answer.
// @evidence contracts/testing.md#distinguishing-cases A wildcard inside a segment stands beside a segment that is one.
// @evidence contracts/testing.md#execution-ownership The cases call one pure function in the lint Go process.
func TestBoundaryPatternsCountDirectories(t *testing.T) {
  paths := []string{"a.ts", "src/a.ts", "src/x/a.ts", "src/x/y/a.ts", "srcx/a.ts", "src/x/ab.ts"}
  for _, row := range []struct {
    pattern string
    want    []string
  }{
    {"src/**/a.ts", []string{"src/a.ts", "src/x/a.ts", "src/x/y/a.ts"}},
    {"**/a.ts", []string{"a.ts", "src/a.ts", "src/x/a.ts", "src/x/y/a.ts", "srcx/a.ts"}},
    {"src/**", []string{"src/a.ts", "src/x/a.ts", "src/x/y/a.ts", "src/x/ab.ts"}},
    {"src/*/a.ts", []string{"src/x/a.ts"}},
    {"src/*", []string{"src/a.ts"}},
    {"src**/a.ts", []string{"src/a.ts", "src/x/a.ts", "src/x/y/a.ts", "srcx/a.ts"}},
    {"src?/a.ts", []string{"srcx/a.ts"}},
    {"src/**/a?.ts", []string{"src/x/ab.ts"}},
    {"./src/a.ts", []string{"src/a.ts"}},
    {"src/a?ts", []string{"src/a.ts"}},
    {"src.*.ts", nil},
  } {
    var got []string
    for _, path := range paths {
      if boundaryPatternMatch(row.pattern, path) {
        got = append(got, path)
      }
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%q matches %q, want %q", row.pattern, got, row.want)
    }
  }
}
