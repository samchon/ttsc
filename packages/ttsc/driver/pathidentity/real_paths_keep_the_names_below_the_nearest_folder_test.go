package pathidentity

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestRealPathsKeepTheNamesBelowTheNearestFolder verifies which part of a path
// the system resolves, and that the rest is returned as it was asked.
//
// An input can be declared before its folder exists, or through a link. The host
// compares the place of a change with the place of the declaration, so both need
// the physical part, and a link without a target must not pass for a file.
//
//  1. Resolve an existing file, a missing one and one two folders deeper.
//  2. Resolve the same file through a link to its folder.
//  3. Remove the target, and require the link as a name below its own folder.
//  4. On Windows, resolve a path whose drive does not exist.
//
// @evidence contracts/testing.md#behavioral-verification NearestExisting and Real answer for real files, folders and a link.
// @evidence contracts/testing.md#independent-expectations The physical temporary folder is asked of the system once, and each answer adds names that the test wrote.
// @evidence contracts/testing.md#distinguishing-cases An existing path, one and three missing names, a link with and without its target and a path without any existing folder differ in one property each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. The link is a junction on Windows, which needs no privilege.
func TestRealPathsKeepTheNamesBelowTheNearestFolder(t *testing.T) {
  root, err := Physical(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  target, link := filepath.Join(root, "target"), filepath.Join(root, "link")
  if err := os.Mkdir(target, 0o700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(target, "a.json"), nil, 0o600); err != nil {
    t.Fatal(err)
  }
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := create(target, link); err != nil {
    t.Fatal(err)
  }
  check := func(path, physical string, below ...string) {
    t.Helper()
    got, names, found := NearestExisting(path)
    if got != physical || !slices.Equal(names, below) || !found {
      t.Errorf("%s: %s %q %t, want %s %q", path, got, names, found, physical, below)
    }
    if got, want := Real(path), filepath.Join(physical, filepath.Join(below...)); got != want {
      t.Errorf("%s: %s, want %s", path, got, want)
    }
  }
  check(target, target)
  check(filepath.Join(target, "a.json"), filepath.Join(target, "a.json"))
  check(filepath.Join(target, "B.json"), target, "B.json")
  check(filepath.Join(target, "One", "Two", "**"), target, "One", "Two", "**")
  check(filepath.Join(link, "a.json"), filepath.Join(target, "a.json"))
  check(filepath.Join(link, "B.json"), target, "B.json")

  if err := os.RemoveAll(target); err != nil {
    t.Fatal(err)
  }
  check(link, root, "link")
  check(filepath.Join(link, "a.json"), root, "link", "a.json")

  if runtime.GOOS != "windows" {
    return
  }
  // No drive has a digit for its letter.
  if physical, below, found := NearestExisting(`1:\One\Two`); found || physical != `1:\One\Two` || len(below) != 0 {
    t.Errorf("a path without a drive: %s %q %t", physical, below, found)
  }
}
