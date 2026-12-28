package linthost

import (
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestInputObservationsRefuseAnAnswerFromBeforeAMove verifies that the ledger
// of the compiler's own questions never lets an answer stand for a target that
// a link reached later.
//
// The ledger names the physical path only for a path that exists, which spares
// every failed lookup a resolution. An answer is safe in that order because it
// is recorded itself and asked again.
//
//  1. Ask one question through a directory link that moves to an empty directory
//     right after the answer.
//  2. Ask again through a second ledger, and join it to the first.
//  3. Require the refusal that names the answer.
//
// @evidence contracts/testing.md#behavioral-verification The ledger asks a real filesystem, and its join is the comparison a kept Program makes.
// @evidence contracts/testing.md#independent-expectations The entry exists only below the first target, so no answer about it holds after the move.
// @evidence contracts/testing.md#distinguishing-cases Each question that also names a physical path has its own row and its own reason.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls on one temporary directory. The directory link is a junction on Windows.
func TestInputObservationsRefuseAnAnswerFromBeforeAMove(t *testing.T) {
  directory := t.TempDir()
  link, before, after := filepath.Join(directory, "link"), filepath.Join(directory, "before"), filepath.Join(directory, "after")
  writeFile(t, filepath.Join(before, "inner", "file"), "text")
  if err := os.Mkdir(after, 0o755); err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct {
    name, below string
    ask         func(fs vfs.FS, path string)
    want        inputProofFailure
  }{
    {"FileExists", "inner/file", func(fs vfs.FS, path string) { fs.FileExists(shimtspath.RootedFilePathFromAbsolute(path)) }, inputProofFileExistsChanged},
    {"ReadFile", "inner/file", func(fs vfs.FS, path string) { fs.ReadFile(shimtspath.RootedFilePathFromAbsolute(path)) }, inputProofContentChanged},
    {"DirectoryExists", "inner", func(fs vfs.FS, path string) {
      fs.DirectoryExists(shimtspath.RootedDirectoryPathFromAbsolute(path))
    }, inputProofDirectoryExistsChanged},
    {"Stat of a file", "inner/file", func(fs vfs.FS, path string) { fs.Stat(shimtspath.RootedPathFromAbsolute(path)) }, inputProofStatChanged},
    {"Stat of a directory", "inner", func(fs vfs.FS, path string) { fs.Stat(shimtspath.RootedPathFromAbsolute(path)) }, inputProofStatChanged},
  } {
    linkWorkspaceDirectory(t, link, before)
    path := filepath.Join(link, row.below)
    kept := newInputObservationFS(linkMovedAfterAnswer{FS: osvfs.FS(), move: func() {
      if err := os.Remove(link); err != nil {
        t.Fatal(err)
      }
      linkWorkspaceDirectory(t, link, after)
    }})
    row.ask(kept, path)
    if _, failure := kept.predicateProof(path); failure != "" {
      t.Errorf("%s: the first answer is refused for %q", row.name, failure)
    }
    current := newInputObservationFS(osvfs.FS())
    row.ask(current, path)
    kept.mergeFrom(current)
    if _, failure := kept.predicateProof(path); failure != row.want {
      t.Errorf("%s: an answer from before the move is refused for %q, want %q", row.name, failure, row.want)
    }
    if err := os.Remove(link); err != nil {
      t.Fatal(err)
    }
  }
}

// linkMovedAfterAnswer moves a link before it names the physical path that
// belongs to an answer already given.
type linkMovedAfterAnswer struct {
  vfs.FS
  move func()
}

func (fs linkMovedAfterAnswer) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  fs.move()
  return fs.FS.Realpath(path)
}
