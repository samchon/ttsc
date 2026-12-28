package pathidentity

import (
  "path/filepath"
  "runtime"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestContainmentFollowsTheGivenLetterCase verifies that a path lies inside a
// folder by its names and by the letter case of its file system.
//
// filepath.Rel folds the letter case on Windows and keeps it on a Mac, whatever
// the volume does. A rule for the files of a project then answered by the
// machine it ran on (samchon/ttsc#3577). A test by the prefix `..` also put a
// folder named `..x` outside.
//
//  1. Ask for each path below a folder under both policies, and compare the
//     containment and the relative path.
//  2. Require the same answer for a folder that ends in a separator.
//  3. Refuse paths that begin at no root, or at the root of another volume.
//  4. Ask for each pair without a policy, and require the answer of the system.
//
// @evidence contracts/testing.md#behavioral-verification Relative, Inside and SystemRelative answer for each pair, and the relative path is compared.
// @evidence contracts/testing.md#independent-expectations Each answer follows from the names in the row and is written out for both policies. Windows alone folds without one.
// @evidence contracts/testing.md#distinguishing-cases The folder itself, a child, a sibling with a common beginning, a folder `..x`, another letter case and the dotted capital I differ in one property each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads no file, so every system answers for both policies. Volumes exist on Windows alone.
func TestContainmentFollowsTheGivenLetterCase(t *testing.T) {
  const elsewhere = ""
  for _, row := range []struct {
    directory, path      string
    sensitive, otherwise string
  }{
    {"/work/app", "/work/app", ".", "."},
    {"/work/app", "/work/app/src/a.ts", "src/a.ts", "src/a.ts"},
    {"/work/app/", "/work/app/src/", "src", "src"},
    {"/work/app", "/work/app/src/../b.ts", "b.ts", "b.ts"},
    {"/work/app", "/work/app/..x/a.ts", "..x/a.ts", "..x/a.ts"},
    {"/", "/work", "work", "work"},
    {"/", "/", ".", "."},
    {"/work/app", "/Work/App/Src/a.ts", elsewhere, "Src/a.ts"},
    {"/work/Ä", "/work/ä/a.ts", elsewhere, "a.ts"},
    {"/work/İ", "/work/i̇/a.ts", elsewhere, elsewhere},
    {"/work/app", "/work", elsewhere, elsewhere},
    {"/work/app", "/", elsewhere, elsewhere},
    {"/work/app", "/work/app-old/a.ts", elsewhere, elsewhere},
    {"/work/app-old", "/work/app/a.ts", elsewhere, elsewhere},
    {"/work/app", "/work/app/../other.ts", elsewhere, elsewhere},
    {"/work/app", "work/app/a.ts", elsewhere, elsewhere},
    {"work", "work/a.ts", elsewhere, elsewhere},
    {"..", "../..", elsewhere, elsewhere},
    {"", "/work", elsewhere, elsewhere},
  } {
    for caseSensitive, want := range map[bool]string{true: row.sensitive, false: row.otherwise} {
      got, inside := Relative(row.directory, row.path, caseSensitive)
      if filepath.ToSlash(got) != want || inside != (want != elsewhere) || Inside(row.directory, row.path, caseSensitive) != inside {
        t.Errorf("%s in %s, letter case %t: %q %t, want %q", row.path, row.directory, caseSensitive, got, inside, want)
      }
    }
    want := row.sensitive
    if runtime.GOOS == "windows" {
      want = row.otherwise
    }
    if got, inside := SystemRelative(row.directory, row.path); filepath.ToSlash(got) != want || inside != (want != elsewhere) {
      t.Errorf("%s in %s without a policy: %q %t, want %q", row.path, row.directory, got, inside, want)
    }
  }

  if runtime.GOOS != "windows" {
    return
  }
  for _, row := range []struct{ directory, path, want string }{
    {`C:\work`, `c:\work\a.ts`, "a.ts"},
    {`C:\`, `C:\work\a.ts`, `work\a.ts`},
    {`C:/work`, `C:\work\src/a.ts`, `src\a.ts`},
    {`\\server\share`, `\\SERVER\Share\a.ts`, "a.ts"},
    {`\\server\share`, `\\server\share`, "."},
    {`C:\work`, `D:\work\a.ts`, elsewhere},
    {`C:\work`, `\work\a.ts`, elsewhere},
    {`C:\`, `C:work`, elsewhere},
    {`\\server\share`, `\\server\share-b\a.ts`, elsewhere},
  } {
    if got, inside := Relative(row.directory, row.path, true); got != row.want || inside != (row.want != elsewhere) {
      t.Errorf("%s in %s: %q %t, want %q", row.path, row.directory, got, inside, row.want)
    }
  }
}

// TestCompilerKeysFoldAsTheCompilerDoes verifies that two spellings share a key
// exactly where the compiler holds one answer for them.
//
// The records of what a compiler read are joined by this key. A lookup under
// strings.ToLower misses a file whose name has a letter that the compiler keeps.
//
//  1. Take the key of one path in several spellings under both policies.
//  2. Require the text of the compiler for separators, `..` and letter case, and
//     the dotted capital I unchanged.
//
// @evidence contracts/testing.md#behavioral-verification CompilerKey answers for each spelling and policy.
// @evidence contracts/testing.md#independent-expectations Each key is written out from the rule of the compiler, which keeps U+0130.
// @evidence contracts/testing.md#distinguishing-cases The same path stands with and without another letter case, and the letter that strings.ToLower changes stands alone.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads no file.
func TestCompilerKeysFoldAsTheCompilerDoes(t *testing.T) {
  for _, row := range []struct{ path, sensitive, otherwise string }{
    {"/work/a.ts", "/work/a.ts", "/work/a.ts"},
    {"/work/src/../A.ts", "/work/A.ts", "/work/a.ts"},
    {`C:\Work\A.ts`, "C:/Work/A.ts", "c:/work/a.ts"},
    {"/work/Ä.ts", "/work/Ä.ts", "/work/ä.ts"},
    {"/work/İ.ts", "/work/İ.ts", "/work/İ.ts"},
    {"bundled:///libs/lib.D.ts", "bundled:///libs/lib.D.ts", "bundled:///libs/lib.d.ts"},
  } {
    if got := CompilerKey(row.path, tspath.CaseSensitive); got != row.sensitive {
      t.Errorf("%s with its letter case: %q, want %q", row.path, got, row.sensitive)
    }
    if got := CompilerKey(row.path, tspath.CaseInsensitive); got != row.otherwise {
      t.Errorf("%s in any letter case: %q, want %q", row.path, got, row.otherwise)
    }
  }
}
