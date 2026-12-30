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
//  1. Compare a declaration file with a configured path that is written in the
//     same case and in another one.
//  2. Require both answers for a file system that heeds the case and for one that
//     does not.
//  3. Keep a letter apart that only strings.ToLower, and not the compiler, turns
//     into another one.
//
// @evidence contracts/testing.md#behavioral-verification The comparison behind the `path` of a specifier is called with the answer of the file system.
// @evidence contracts/testing.md#independent-expectations The meaning of a case-insensitive file system decides each row, and the compiler keeps U+0130 when it folds a name.
// @evidence contracts/testing.md#distinguishing-cases Each spelling stands beside another file that no case makes equal.
// @evidence contracts/testing.md#execution-ownership The comparison reads its arguments alone, so one host answers for both kinds. TestContainmentFollowsTheGivenLetterCase of pathidentity owns the folder of a specifier without a path.
func TestTypeSpecifierPathsFollowTheCaseOfTheFileSystem(t *testing.T) {
  // Windows calls a path absolute only behind a volume.
  volume := filepath.VolumeName(t.TempDir())
  project := volume + "/work/app"
  for _, row := range []struct {
    declaration, path    string
    sensitive, otherwise bool
  }{
    {"src/Job.ts", "src/Job.ts", true, true},
    {"src/Job.ts", "./src/../src/Job.ts", true, true},
    {"src/Job.ts", volume + "/work/app/src/Job.ts", true, true},
    {"src/Job.ts", volume + "/Work/App/src/Job.ts", false, true},
    {"src/Job.ts", "SRC/job.ts", false, true},
    {"src/Job.ts", "src/Jobs.ts", false, false},
    {"src/İ.ts", "src/İ.ts", true, true},
    {"src/İ.ts", "src/i.ts", false, false},
  } {
    for isCaseSensitive, want := range map[bool]bool{true: row.sensitive, false: row.otherwise} {
      if got := declarationPathMatches(project, project+"/"+row.declaration, row.path, isCaseSensitive); got != want {
        t.Errorf("%s with the path %s and case sensitivity %t matches: %t, want %t", row.declaration, row.path, isCaseSensitive, got, want)
      }
    }
  }
}
