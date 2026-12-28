package inputledger

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestAnAnswerFromBeforeAMoveIsRefused verifies that an answer never stands for
// what lies at its path after the disk moved between the answer and the physical
// path beside it.
//
// The ledger names the physical path only after the answer, for a path that
// exists, which spares it for every failed lookup of a resolution. That order is
// safe because the answer is recorded itself and asked again.
//
//  1. Ask one question about a folder that leaves right after the answer.
//  2. Ask again through a second ledger, and merge it into the first.
//  3. Require the failure that names the question.
//
// @evidence contracts/testing.md#behavioral-verification The ledger asks a real file system, and the merge is the comparison that a kept Program makes.
// @evidence contracts/testing.md#independent-expectations Nothing lies at the path after the move, so no answer about it holds.
// @evidence contracts/testing.md#distinguishing-cases Each question that also names a physical path has its own row and its own failure, and the first answer alone has none.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary folder that it renames. It starts no process.
func TestAnAnswerFromBeforeAMoveIsRefused(t *testing.T) {
  root := t.TempDir()
  folder, away := filepath.Join(root, "folder"), filepath.Join(root, "away")
  file := filepath.Join(folder, "file")
  if err := os.Mkdir(folder, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte("text"), 0o644); err != nil {
    t.Fatal(err)
  }
  rename := func(from, to string) {
    t.Helper()
    if err := os.Rename(from, to); err != nil {
      t.Fatal(err)
    }
  }
  for _, row := range []struct {
    name, path string
    ask        func(fs vfs.FS, path string)
    want       Failure
  }{
    {"FileExists", file, func(fs vfs.FS, path string) { fs.FileExists(tspath.RootedFilePathFromAbsolute(path)) }, FailureFileExistsChanged},
    {"ReadFile", file, func(fs vfs.FS, path string) { fs.ReadFile(tspath.RootedFilePathFromAbsolute(path)) }, FailureContentChanged},
    {"DirectoryExists", folder, func(fs vfs.FS, path string) { fs.DirectoryExists(tspath.RootedDirectoryPathFromAbsolute(path)) }, FailureDirectoryExistsChanged},
    {"Stat of a file", file, func(fs vfs.FS, path string) { fs.Stat(tspath.RootedPathFromAbsolute(path)) }, FailureStatChanged},
    {"Stat of a directory", folder, func(fs vfs.FS, path string) { fs.Stat(tspath.RootedPathFromAbsolute(path)) }, FailureStatChanged},
  } {
    moved := false
    kept := New(movesBeforeRealpath{FS: osvfs.FS(), move: func() {
      if !moved {
        moved = true
        rename(folder, away)
      }
    }})
    row.ask(kept, row.path)
    if _, failure := kept.Prove(row.path); failure != "" || !moved {
      t.Errorf("%s: the first answer has the failure %q, moved=%v", row.name, failure, moved)
    }
    current := New(osvfs.FS())
    row.ask(current, row.path)
    kept.Merge(current)
    if _, failure := kept.Prove(row.path); failure != row.want {
      t.Errorf("%s: an answer from before the move has the failure %q, want %q", row.name, failure, row.want)
    }
    if moved {
      rename(away, folder)
    }
  }
}

// movesBeforeRealpath runs move before it names the physical path that belongs
// to an answer already given.
type movesBeforeRealpath struct {
  vfs.FS
  move func()
}

func (fs movesBeforeRealpath) Realpath(path tspath.RootedPath) tspath.RootedPath {
  fs.move()
  return fs.FS.Realpath(path)
}
