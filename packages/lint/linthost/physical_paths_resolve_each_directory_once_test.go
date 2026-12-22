package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsResolveEachDirectoryOnce verifies files are resolved through
// their directories, and a later generation repeats only what links can change
// (#2174).
//
// Every file once followed the links of its whole path by itself, and one
// changed import repeated that for all files.
//
//  1. Resolve the files of two directories, one of them in a linked package,
//     and count directory, file and component lookups.
//  2. Start a generation with the same files, a new file and a new directory.
//  3. Redirect the link, replace a directory by a link and a link by a
//     directory, and link a single file.
//  4. Require the physical path that following the whole path gives.
//
// @evidence contracts/testing.md#behavioral-verification The index answers real directories, files and links of a temporary tree.
// @evidence contracts/testing.md#independent-expectations The fixture chooses each physical path; counts follow from its number of directories and files.
// @evidence contracts/testing.md#distinguishing-cases Known, new and linked directories, and plain and linked files, separate every lookup kind.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the case that needs a file link is left out where the system does not permit one.
func TestPhysicalPathsResolveEachDirectoryOnce(t *testing.T) {
  root := realProjectPath(t.TempDir())
  plain, first, second := filepath.Join(root, "plain"), filepath.Join(root, "first"), filepath.Join(root, "second")
  alias := filepath.Join(root, "alias")
  var files []string
  for i := range 5 {
    name := fmt.Sprintf("file%d.ts", i)
    for _, directory := range []string{plain, first, second} {
      writeFile(t, filepath.Join(directory, name), "export {};\n")
    }
    files = append(files, filepath.Join(plain, name), filepath.Join(alias, name))
  }
  linkWorkspaceDirectory(t, alias, first)
  relink := func(link, target string) {
    t.Helper()
    if err := os.RemoveAll(link); err != nil {
      t.Fatal(err)
    }
    if target != "" {
      linkWorkspaceDirectory(t, link, target)
    }
  }
  t.Cleanup(func() {
    _ = os.Remove(alias)
    _ = os.Remove(plain)
  })

  index := newPhysicalPaths()
  var before physicalPathWork
  check := func(label string, files []string, physical func(string) string, directories, resolved int) {
    t.Helper()
    index.prepare(files, 4)
    for _, file := range files {
      if got, want := index.resolve(file), physical(file); got != want || got != realProjectPath(file) {
        t.Fatalf("%s: %s resolved to %s, want %s", label, file, got, want)
      }
    }
    work := index.work
    if got := work.directories - before.directories; got != directories {
      t.Fatalf("%s resolved %d directories, want %d", label, got, directories)
    }
    if got := work.files - before.files; got != resolved {
      t.Fatalf("%s resolved %d files, want %d", label, got, resolved)
    }
    before = work
  }
  under := func(targets map[string]string) func(string) string {
    return func(file string) string {
      if target, ok := targets[filepath.Dir(file)]; ok {
        return filepath.Join(target, filepath.Base(file))
      }
      return file
    }
  }

  check("a first generation", files, under(map[string]string{alias: first}), 2, 0)
  check("the same generation", files, under(map[string]string{alias: first}), 0, 0)
  if index.work.components != 0 {
    t.Fatalf("one generation looked at %d path components", index.work.components)
  }

  // Only the linked directory can have moved without an event.
  index.advance()
  check("the next generation", files, under(map[string]string{alias: first}), 1, 0)
  depth := 1
  for directory := plain; directory != filepath.Dir(directory); directory = filepath.Dir(directory) {
    depth++
  }
  if index.work.components != depth {
    t.Fatalf("looked at %d path components, want the %d of one path", index.work.components, depth)
  }

  added, fresh := filepath.Join(plain, "added.ts"), filepath.Join(root, "fresh", "new.ts")
  writeFile(t, added, "export {};\n")
  writeFile(t, fresh, "export {};\n")
  plainFiles := []string{filepath.Join(plain, "file0.ts"), filepath.Join(plain, "file1.ts")}
  index.advance()
  check("an added file and an added directory", append(plainFiles, added, fresh), under(nil), 1, 1)
  if len(index.directories) != 2 || index.directories[plain] == nil || index.directories[filepath.Dir(fresh)] == nil {
    t.Fatalf("the index keeps %d directories, want the two that still hold files", len(index.directories))
  }

  relink(alias, second)
  index.advance()
  check("a redirected link", files, under(map[string]string{alias: second}), 1, 0)
  relink(alias, "")
  writeFile(t, filepath.Join(alias, "file0.ts"), "export {};\n")
  relink(plain, first)
  index.advance()
  check("a link and a directory replaced by each other", []string{plainFiles[0], filepath.Join(alias, "file0.ts")}, under(map[string]string{plain: first}), 2, 0)

  linked := filepath.Join(second, "linked.ts")
  if err := os.Symlink(filepath.Join(first, "file0.ts"), linked); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  index.advance()
  check("a linked file", []string{linked}, func(string) string { return filepath.Join(first, "file0.ts") }, 1, 1)
}
