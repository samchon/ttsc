package graph

import (
  "strings"
  "testing"
)

// TestDumpPathsFollowTheCasePolicy verifies spellings that differ in case are
// one file exactly where the Program says so, also behind a link
// (samchon/ttsc#3774).
//
// A link keeps the case of its target's spelling on macOS. The second spelling
// of the file was refused as a contradiction, and no graph was published.
//
// The dotted capital I has no lower case for the compiler or for Windows, so
// `İ.ts` and `i.ts` are two files under either policy (samchon/ttsc#4014).
//
//  1. Map two spellings of one path, one behind a link and the two files of the
//     dotted capital I, under each policy.
//  2. Compare the roots of paths on shares and drives.
//  3. Offer two policies at once.
//
// @evidence contracts/testing.md#behavioral-verification The mapper answers for supplied paths, and its wire paths and latched error are read.
// @evidence contracts/testing.md#independent-expectations The first spelling of a file names it. A share is a filesystem of its own, and Windows ignores the case of servers, shares and drives.
// @evidence contracts/testing.md#distinguishing-cases The first three paths are one file or three, by the policy alone. The last two are never one, although Go's own lower case makes them equal. Two shares of one server have different roots.
// @evidence contracts/testing.md#execution-ownership The link is a function of the test in the mapper's own field, so no file is read.
func TestDumpPathsFollowTheCasePolicy(t *testing.T) {
  for sensitive, want := range map[bool][]string{
    false: {"src/A.ts", "src/A.ts", "src/A.ts", "src/İ.ts", "src/i.ts"},
    true:  {"src/A.ts", "src/a.ts", "SRC/a.ts", "src/İ.ts", "src/i.ts"},
  } {
    mapper := newDumpPathMapper("/project", sensitive)
    mapper.canonicalize = func(path string) string { return strings.Replace(path, "/link/", "/SRC/", 1) }
    got := []string{}
    for _, path := range []string{"/project/src/A.ts", "/project/src/a.ts", "/project/link/a.ts", "/project/src/İ.ts", "/project/src/i.ts"} {
      got = append(got, mapper.mapPath(path))
    }
    if err := mapper.err(); err != nil {
      t.Errorf("case-sensitive %v: %v", sensitive, err)
    }
    requireList(t, "wire paths", got, want)
  }
  for _, row := range []struct {
    left, right        string
    sensitive, ignored bool
  }{
    {"//server/share", "//server/share/a.ts", true, true},
    {"//server/share/app", "//SERVER/Share/a.ts", false, true},
    {"//server/share/app", "//server/other/a.ts", false, false},
    {"c:/app", "C:/a.ts", false, true},
  } {
    if got := dumpPathRootsEqual(row.left, row.right, true); got != row.sensitive {
      t.Errorf("%s and %s have one root: %v, want %v", row.left, row.right, got, row.sensitive)
    }
    if got := dumpPathRootsEqual(row.left, row.right, false); got != row.ignored {
      t.Errorf("%s and %s have one root without case: %v, want %v", row.left, row.right, got, row.ignored)
    }
  }
  if err := newDumpPathMapper("/project", true, false).err(); err == nil || !strings.Contains(err.Error(), "at most one case policy") {
    t.Errorf("two policies gave %v", err)
  }
}
