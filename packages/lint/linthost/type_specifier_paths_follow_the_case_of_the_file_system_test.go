package linthost

import (
  "path/filepath"
  "testing"
)

// TestTypeSpecifierPathsFollowTheCaseOfTheFileSystem verifies that a specifier
// tells two paths apart by case only where the file system does.
//
// The Program knows whether its file system does. The rule once asked for the
// name of the operating system, which is wrong for a macOS volume.
//
//  1. Compare a declaration file with a configured path, and with a directory,
//     that is written in the same case and in another one.
//  2. Require both answers for a file system that heeds the case and for one that
//     does not.
//
// @evidence contracts/testing.md#behavioral-verification The two comparisons behind the `path` of a specifier and its absence are called with the answer of the file system.
// @evidence contracts/testing.md#independent-expectations The meaning of a case-insensitive file system decides each row.
// @evidence contracts/testing.md#distinguishing-cases Each spelling stands beside another file or folder that no case makes equal.
// @evidence contracts/testing.md#execution-ownership The comparisons read their arguments alone, so one host answers for both kinds.
func TestTypeSpecifierPathsFollowTheCaseOfTheFileSystem(t *testing.T) {
  // Windows calls a path absolute only behind a volume.
  volume := filepath.VolumeName(t.TempDir())
  project, declaration := volume+"/work/app", volume+"/work/app/src/Job.ts"
  for _, row := range []struct {
    path                 string
    sensitive, otherwise bool
  }{
    {"src/Job.ts", true, true},
    {"./src/../src/Job.ts", true, true},
    {volume + "/work/app/src/Job.ts", true, true},
    {volume + "/Work/App/src/Job.ts", false, true},
    {"SRC/job.ts", false, true},
    {"src/Jobs.ts", false, false},
  } {
    for isCaseSensitive, want := range map[bool]bool{true: row.sensitive, false: row.otherwise} {
      if got := declarationPathMatches(project, declaration, row.path, isCaseSensitive); got != want {
        t.Errorf("the path %s with case sensitivity %t matches: %t, want %t", row.path, isCaseSensitive, got, want)
      }
    }
  }
  for _, row := range []struct {
    directory            string
    sensitive, otherwise bool
  }{
    {"/work/app", true, true},
    {"/work", true, true},
    {"/Work/App", false, true},
    {"/work/app-old", false, false},
    {"/work/ap", false, false},
  } {
    for isCaseSensitive, want := range map[bool]bool{true: row.sensitive, false: row.otherwise} {
      if got := pathIsWithin(volume+row.directory, declaration, isCaseSensitive); got != want {
        t.Errorf("the directory %s with case sensitivity %t holds the file: %t, want %t", row.directory, isCaseSensitive, got, want)
      }
    }
  }
}
