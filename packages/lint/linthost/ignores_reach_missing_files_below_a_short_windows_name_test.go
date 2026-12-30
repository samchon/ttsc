//go:build windows

package linthost

import (
  "path/filepath"
  "testing"
)

// TestIgnoresReachMissingFilesBelowAShortWindowsName verifies that a pattern of
// a project opened by its 8.3 name selects a file that does not exist yet.
//
// Windows resolves the short name of a project only through a file that exists.
// A generated file is matched before it is written, so its folder has to give
// it the identity of the project.
//
//  1. Ask Windows for the 8.3 name of a temporary project.
//  2. Match a generated file below that name, which does not exist.
//  3. Match the same relative file of another project.
//
// @evidence contracts/testing.md#behavioral-verification matchAnyPattern, which decides the ignores of a config, answers for authored names.
// @evidence contracts/testing.md#independent-expectations GetShortPathName supplies the short name. The pattern names the generated folder of one project alone.
// @evidence contracts/testing.md#distinguishing-cases A matcher that compares the spellings misses the first file, and one that compares the end of the path accepts the second.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over two temporary folders. A volume without 8.3 names skips it.
func TestIgnoresReachMissingFilesBelowAShortWindowsName(t *testing.T) {
  long := realProjectPath(t.TempDir())
  short := windowsShortPathForTest(t, long)
  generated := []string{"generated/**"}
  if !matchAnyPattern(short, generated, filepath.Join(long, "generated", "types", "validator.ts")) {
    t.Error("the long name of a missing generated file is not matched")
  }
  if !matchAnyPattern(short, generated, filepath.Join(short, "generated", "types", "validator.ts")) {
    t.Error("the short name of a missing generated file is not matched")
  }
  outside := filepath.Join(realProjectPath(t.TempDir()), "generated", "types", "validator.ts")
  if matchAnyPattern(short, generated, outside) {
    t.Error("a file of another project is matched")
  }
}
