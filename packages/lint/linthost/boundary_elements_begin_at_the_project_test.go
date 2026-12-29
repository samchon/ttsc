package linthost

import (
  "path/filepath"
  "testing"
)

// TestBoundaryElementsBeginAtTheProject verifies that a pattern is held against
// the path below the current directory before the longer ends of the path.
//
// A folder whose name begins with two dots counted as one outside of the
// project, and the letter case was that of the operating system. A folder above
// the project could then stand for the first name of a pattern.
//
//  1. Take a pattern that both the path below the project and a longer end of the
//     whole path match.
//  2. Require the shorter one for each file of the project.
//  3. Require the longer one for a file of another folder, also when only the
//     letter case of a file system that heeds it tells the two apart.
//
// @evidence contracts/testing.md#behavioral-verification classifyBoundaryFileCompiled classifies authored paths by one compiled element, and the place of each file in it is compared.
// @evidence contracts/testing.md#independent-expectations The documented patterns are written from the project on, so the names of the authored paths decide each row.
// @evidence contracts/testing.md#distinguishing-cases The paths differ in two dots before a name, one capital letter and the policy for it.
// @evidence contracts/testing.md#execution-ownership Authored paths need no file, Program or process.
func TestBoundaryElementsBeginAtTheProject(t *testing.T) {
  // Windows calls a path absolute only behind a volume.
  volume := filepath.VolumeName(t.TempDir())
  elements := compileBoundaryElements([]boundaryElement{{Type: "part", Pattern: "*/x/**"}}).elements
  for _, row := range []struct {
    path            string
    isCaseSensitive bool
    local           string
  }{
    {"/r/w/x/b/x/a.ts", true, "a.ts"},
    {"/r/w/x/..b/x/a.ts", true, "a.ts"},
    {"/R/w/x/b/x/a.ts", false, "a.ts"},
    {"/R/w/x/b/x/a.ts", true, "b/x/a.ts"},
  } {
    file := classifyBoundaryFileCompiled(volume+row.path, volume+"/r/w/x", row.isCaseSensitive, elements)
    if file == nil || file.LocalPath != row.local {
      t.Errorf("%s with case sensitivity %t is %+v, want %s in its element", row.path, row.isCaseSensitive, file, row.local)
    }
  }
}
