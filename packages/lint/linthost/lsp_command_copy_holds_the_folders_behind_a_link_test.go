package linthost

import (
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "testing"
)

// TestLSPCommandCopyHoldsTheFoldersBehindALink verifies that the copy of a
// project holds a linked folder whole, and links that lead to each other once.
//
// A link is a folder of the copy. When a folder in it arrives empty, an import
// through it finds no module, and a rule decides from half a project
// (samchon/ttsc#3890).
//
//  1. Copy a project with a link to a folder that has a subfolder, a file in it
//     and dependencies in it.
//  2. Read both through the link.
//  3. Copy two folders that link to each other by relative texts, and compare the
//     whole listing.
//
// @evidence contracts/testing.md#behavioral-verification copyProjectTree copies authored trees, and the files of the copy are read and listed.
// @evidence contracts/testing.md#independent-expectations The texts are the ones the test wrote. Each folder may appear once along a chain of links, which gives the listing by hand.
// @evidence contracts/testing.md#distinguishing-cases A walk that enters a link but no plain folder in it loses the leaf. A guard that knows a link by the joined text of its target meets a new name at every step and copies the circle until the system refuses the path.
// @evidence contracts/testing.md#execution-ownership Direct calls in this Go process on temporary folders. The text of a junction is absolute, so Windows has no circle of relative links to ask for.
func TestLSPCommandCopyHoldsTheFoldersBehindALink(t *testing.T) {
  runBesideOthers(t)
  project, copied := t.TempDir(), t.TempDir()
  for name, text := range map[string]string{
    "real/deep/leaf.ts":                   "leaf",
    "real/deep/node_modules/dep/index.js": "dependency",
  } {
    writeFile(t, filepath.Join(project, filepath.FromSlash(name)), text)
  }
  linkDirectory(t, filepath.Join(project, "real"), filepath.Join(project, "alias"))
  if err := copyProjectTree(project, copied, nil); err != nil {
    t.Fatal(err)
  }
  for _, folder := range []string{"real", "alias"} {
    deep := filepath.Join(copied, folder, "deep")
    for name, want := range map[string]string{"leaf.ts": "leaf", "node_modules/dep/index.js": "dependency"} {
      if text, err := os.ReadFile(filepath.Join(deep, filepath.FromSlash(name))); err != nil || string(text) != want {
        t.Errorf("%s/deep/%s holds %q in the copy: %v", folder, name, text, err)
      }
    }
  }

  if runtime.GOOS == "windows" {
    return
  }
  project, copied = t.TempDir(), t.TempDir()
  writeFile(t, filepath.Join(project, "one", "a.ts"), "a")
  writeFile(t, filepath.Join(project, "two", "b.ts"), "b")
  for link, target := range map[string]string{"one/to-two": "../two", "two/to-one": "../one"} {
    if err := os.Symlink(target, filepath.Join(project, link)); err != nil {
      t.Fatal(err)
    }
  }
  if err := copyProjectTree(project, copied, nil); err != nil {
    t.Fatal(err)
  }
  var found []string
  if err := fs.WalkDir(os.DirFS(copied), ".", func(path string, entry fs.DirEntry, err error) error {
    if err == nil && !entry.IsDir() {
      found = append(found, path)
    }
    return err
  }); err != nil {
    t.Fatal(err)
  }
  want := []string{
    "one/a.ts", "one/to-two/b.ts", "one/to-two/to-one/a.ts",
    "two/b.ts", "two/to-one/a.ts", "two/to-one/to-two/b.ts",
  }
  if !slices.Equal(found, want) {
    t.Errorf("the copy of the circle holds %v, want %v", found, want)
  }
}
