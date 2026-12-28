package linthost

import (
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestLSPCommandCopyTakesWhatItCanRead verifies which entries of a project reach
// its copy, which paths the compiler reads there, and that a copy which cannot
// be written fails.
//
// A link inside the project is a directory of the copy, so an edit of the copy
// cannot reach the project through it. An entry that cannot be read has nothing
// to copy. A copy that lacks a file it could have had would let a rule decide
// from half a project.
//
//  1. Copy a tree with linked, looping, nested, sealed and unreadable entries.
//     Compare the names in the copy, and read a nested dependency through it.
//  2. Occupy the place of an entry in the copy, one at a time.
//  3. Ask the file system of a copy for paths in it, beside it and above it.
//  4. Create the copy without any private temporary folder, and of a project whose
//     paths leave no room for the longer ones of a copy.
//
// @evidence contracts/testing.md#behavioral-verification copyProjectTree, copyCommandProject and commandCopyFS run on an owned tree, and the listing of the copy, the read texts and the errors are compared.
// @evidence contracts/testing.md#independent-expectations The listing names exactly the files the test authored without the ones it made unreadable, and each occupied place is one the operating system refuses to replace.
// @evidence contracts/testing.md#distinguishing-cases A link to a directory is copied, a link back to a directory around it ends there, and one without a target is absent. An occupied file, directory and dependency link each fail, inside of a link and outside of one.
// @evidence contracts/testing.md#execution-ownership Direct calls in this Go process on temporary directories. A Windows account without the privilege for a symbolic link gets junctions. A device and permissions exist on POSIX only, and permissions bind no administrator.
func TestLSPCommandCopyTakesWhatItCanRead(t *testing.T) {
  runBesideOthers(t)
  posix := runtime.GOOS != "windows"
  seed := func() string {
    project := realProjectPath(t.TempDir())
    for name, text := range map[string]string{
      "src/main.ts":                      "main",
      "real/inner.ts":                    "inner",
      "real/node_modules/dep/index.js":   "dependency of real",
      "real/.git/config":                 "history",
      "nested/index.ts":                  "nested",
      "nested/node_modules/dep/index.js": "dependency of nested",
      "plain/node_modules":               "a file",
      "node_modules/dep/index.js":        "dependency of the project",
      ".git":                             "gitdir: elsewhere",
    } {
      writeFile(t, filepath.Join(project, filepath.FromSlash(name)), text)
    }
    linkDirectory(t, filepath.Join(project, "real"), filepath.Join(project, "alias"))
    return project
  }
  names := func(root string) string {
    var found []string
    if err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
      if err != nil || entry.IsDir() {
        return err
      }
      name, err := filepath.Rel(root, path)
      found = append(found, filepath.ToSlash(name))
      return err
    }); err != nil {
      t.Fatal(err)
    }
    return strings.Join(found, " ")
  }

  project := seed()
  linkDirectory(t, filepath.Join(project, "real"), filepath.Join(project, "real", "back"))
  gone := filepath.Join(project, "gone")
  if err := os.Mkdir(gone, 0o755); err != nil {
    t.Fatal(err)
  }
  linkDirectory(t, gone, filepath.Join(project, "src", "dangling"))
  linkDirectory(t, gone, filepath.Join(project, "real", "dangling"))
  if err := os.Remove(gone); err != nil {
    t.Fatal(err)
  }
  if posix {
    forbidden := filepath.Join(project, "forbidden")
    writeFile(t, forbidden, "forbidden")
    if err := os.Symlink(os.DevNull, filepath.Join(project, "device")); err != nil {
      t.Fatal(err)
    }
    if err := os.Chmod(forbidden, 0); err != nil {
      t.Fatal(err)
    }
    if _, err := os.ReadFile(forbidden); err == nil {
      // An administrator reads it, so the copy may hold it.
      if err := os.Remove(forbidden); err != nil {
        t.Fatal(err)
      }
    }
  }
  copied, work := t.TempDir(), &lspCommandWork{}
  if err := copyProjectTree(project, copied, work); err != nil {
    t.Fatal(err)
  }
  // A directory link lists as an entry of its own, and back holds real once.
  modules := func(path string) {
    assertFileText(t, filepath.Join(copied, path, "node_modules", "dep", "index.js"), "dependency of "+filepath.Base(path))
    if err := os.Remove(filepath.Join(copied, path, "node_modules")); err != nil {
      t.Errorf("%s has no link to its dependencies: %v", path, err)
    }
  }
  modules("real")
  modules("nested")
  assertFileText(t, filepath.Join(copied, "alias", "node_modules", "dep", "index.js"), "dependency of real")
  for _, path := range []string{"alias", filepath.Join("real", "back")} {
    if err := os.Remove(filepath.Join(copied, path, "node_modules")); err != nil {
      t.Errorf("%s has no link to its dependencies: %v", path, err)
    }
  }
  if got, want := names(copied), "alias/inner.ts nested/index.ts real/back/inner.ts real/inner.ts src/main.ts"; got != want {
    t.Errorf("the copy holds %s, want %s", got, want)
  }
  if work.Copied != 5 {
    t.Errorf("%d files were counted, want 5", work.Copied)
  }
  if err := copyProjectTree(filepath.Join(project, "absent"), copied, nil); err != nil {
    t.Errorf("a project that is gone: %v", err)
  }

  for _, occupied := range []struct{ name, inside string }{
    {"a file", "src/main.ts/occupied"},
    {"a file of a link", "alias/inner.ts/occupied"},
    {"a link", "alias"},
    {"the dependencies of a package", "nested/node_modules"},
    {"the dependencies of a link", "alias/node_modules"},
  } {
    target := t.TempDir()
    writeFile(t, filepath.Join(target, filepath.FromSlash(occupied.inside)), "occupied")
    if err := copyProjectTree(seed(), target, nil); err == nil {
      t.Errorf("%s was copied over an occupied place", occupied.name)
    }
  }

  workspace := seed()
  app := filepath.Join(workspace, "nested")
  staged, err := copyCommandProject(app, []string{t.TempDir()}, nil)
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(staged.remove)
  files := staged.files(osvfs.FS())
  if text, ok := files.ReadFile(shimtspath.RootedFilePath(filepath.ToSlash(staged.root) + "/index.ts")); !ok || text != "nested" {
    t.Errorf("a file of the copy: %q, %t", text, ok)
  }
  if text, ok := files.ReadFile(shimtspath.RootedFilePath(filepath.ToSlash(filepath.Dir(staged.root)) + "/real/inner.ts")); !ok || text != "inner" {
    t.Errorf("a file beside the copy: %q, %t", text, ok)
  }
  if got := files.(commandCopyFS); got.original(got.directory) != got.volume+"/" || got.original("/beside") != "/beside" || got.original(got.root) != got.root {
    t.Errorf("the edges of the copy are read at %q, %q and %q", got.original(got.directory), got.original("/beside"), got.original(got.root))
  }
  if got, want := staged.path(app, filepath.Join(workspace, "real")), filepath.Join(filepath.Dir(staged.root), "real"); got != want {
    t.Errorf("a path above the project is %s, want %s", got, want)
  }
  if !posix {
    if got := staged.place(`Q:\elsewhere`); got != `Q:\elsewhere` {
      t.Errorf("a path of another volume is %s", got)
    }
  }

  bare := t.TempDir()
  writeFile(t, filepath.Join(bare, "node_modules", ".cache"), "no directory")
  if _, err := copyCommandProject(bare, nil, nil); err == nil || !strings.Contains(err.Error(), "@ttsc/lint: no private LSP workspace outside ") {
    t.Errorf("a copy without a temporary folder: %v", err)
  }

  // The path of a copy is longer than the one of its project. A file just below
  // the limit of the system has therefore no place in it.
  // A folder that refuses a new one is named as well, except to an administrator.
  limit := 4095
  if runtime.GOOS == "darwin" {
    limit = 1023
  }
  if posix {
    sealed := t.TempDir()
    if err := os.Chmod(sealed, 0o555); err != nil {
      t.Fatal(err)
    }
    if made, err := copyCommandProject(bare, []string{sealed}, nil); err == nil {
      made.remove()
    } else if !strings.HasPrefix(err.Error(), "@ttsc/lint: create LSP temp workspace: ") {
      t.Errorf("a copy below a sealed folder: %v", err)
    }
    deep, base := bare, t.TempDir()
    for len(deep) < limit-250 {
      deep = filepath.Join(deep, strings.Repeat("d", 200))
    }
    writeFile(t, filepath.Join(deep, strings.Repeat("f", limit-10-len(deep)-1)), "")
    if _, err := copyCommandProject(bare, []string{base}, nil); err == nil || !strings.HasPrefix(err.Error(), "@ttsc/lint: copy LSP workspace: ") {
      t.Errorf("a copy whose paths are too long: %v", err)
    }
    if left := names(base); left != "" {
      t.Errorf("the failed copy left %s", left)
    }
  }
}
