package rule

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestProjectInputTraceFollowsFileLinks verifies that the input index follows
// both an edited file link and a recorded link after revalidation (#3206).
//
//  1. Read a file directly and report an edit through a link to it.
//  2. Read through the link and move it between two equal files.
//  3. Confirm the read, change the new target and reject the old result.
//
// @evidence contracts/testing.md#behavioral-verification A real trace records the file, selects reported sources and repeats the read after a link moves.
// @evidence contracts/testing.md#independent-expectations Two different names hold equal bytes until the last write. Only the current target can change the link's answer.
// @evidence contracts/testing.md#distinguishing-cases Resolving the parent alone misses the file link. Keeping the initial index after a successful replay misses the new target.
// @evidence contracts/testing.md#execution-ownership The case uses temporary files without a watcher. Windows exercises a directory junction without requiring file link privileges.
func TestProjectInputTraceFollowsFileLinks(t *testing.T) {
  root := t.TempDir()
  first := filepath.Join(root, "first", "input.ts")
  second := filepath.Join(root, "second", "input.ts")
  link := filepath.Join(root, "linked.ts")
  entry := link
  point := func(target string) error { return os.Symlink(target, entry) }
  if runtime.GOOS == "windows" {
    link = filepath.Join(entry, "input.ts")
    point = func(target string) error { return windowsjunction.Create(entry, filepath.Dir(target)) }
  }
  for _, name := range []string{first, second} {
    if err := os.Mkdir(filepath.Dir(name), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(name, []byte("same"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  if err := point(first); err != nil {
    t.Fatal(err)
  }
  direct := NewProjectInputTrace(nil)
  if direct.Touches(link) {
    t.Fatal("empty trace claimed a source")
  }
  if _, err := direct.ReadFile(first); err != nil {
    t.Fatal(err)
  }
  if !direct.Touches(link) || direct.Touches(second) {
    t.Error("missed an edit through a file link")
  }
  through := NewProjectInputTrace(nil)
  if _, err := through.ReadFile(link); err != nil {
    t.Fatal(err)
  }
  if !through.Touches(first) || through.Touches(second) {
    t.Fatal("wrong initial target")
  }
  if err := os.Remove(entry); err != nil {
    t.Fatal(err)
  }
  if err := point(second); err != nil {
    t.Fatal(err)
  }
  if !through.Stands(nil) {
    t.Fatal("identical bytes did not stand")
  }
  if !through.Touches(second) || through.Touches(first) {
    t.Error("kept the previous link target")
  }
  if err := os.WriteFile(second, []byte("changed"), 0o644); err != nil {
    t.Fatal(err)
  }
  if through.Stands(nil) {
    t.Fatal("lost a change to the new target")
  }

  // Missing child inside a linked directory resolves its parent directory link,
  // while a missing file in an unrelated directory reports false.
  dirLink := filepath.Join(root, "dir-link")
  targetDir := filepath.Join(root, "first")
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(dirLink, targetDir); err != nil {
      t.Fatal(err)
    }
  } else if err := os.Symlink(targetDir, dirLink); err != nil {
    t.Fatal(err)
  }
  listed := NewProjectInputTrace(nil)
  if _, err := listed.ReadDir(targetDir); err != nil {
    t.Fatal(err)
  }
  if !listed.Touches(filepath.Join(dirLink, "missing-child.ts")) {
    t.Error("missed missing child under linked directory")
  }
  if listed.Touches(filepath.Join(root, "second", "missing-unrelated.ts")) {
    t.Error("claimed missing child under unrelated directory")
  }
  // Missing child under a linked directory whose target was NOT recorded
  // exercises the parent-directory physical-path check and returns false.
  unrecordedDirLink := filepath.Join(root, "unrecorded-dir-link")
  secondDir := filepath.Join(root, "second")
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(unrecordedDirLink, secondDir); err != nil {
      t.Fatal(err)
    }
  } else if err := os.Symlink(secondDir, unrecordedDirLink); err != nil {
    t.Fatal(err)
  }
  if listed.Touches(filepath.Join(unrecordedDirLink, "missing-child.ts")) {
    t.Error("claimed missing child under unrecorded linked directory")
  }
  // File symlink inside a non-linked directory pointing to an unrecorded file
  // exercises the final fallback return false when parent has no link.
  if runtime.GOOS != "windows" {
    unrecordedFileLink := filepath.Join(root, "unrecorded-file-link.ts")
    if err := os.Symlink(second, unrecordedFileLink); err != nil {
      t.Fatal(err)
    }
    if listed.Touches(unrecordedFileLink) {
      t.Error("claimed unrecorded file symlink")
    }
  }

  // WalkProjectInputs honors fs.SkipDir returned by visit on a ReadDir failure
  // and fs.SkipAll returned from the root callback.
  if err := WalkProjectInputs(unreadableDirReader{}, "/virtual-unreadable", func(_ string, _ fs.DirEntry, walkErr error) error {
    if walkErr != nil {
      return fs.SkipDir
    }
    return nil
  }); err != nil {
    t.Errorf("WalkProjectInputs did not honor SkipDir on ReadDir error: %v", err)
  }
  if err := WalkProjectInputs(unreadableDirReader{}, "/virtual-unreadable", func(_ string, _ fs.DirEntry, _ error) error {
    return fs.SkipAll
  }); err != nil {
    t.Errorf("WalkProjectInputs did not honor SkipAll: %v", err)
  }
}

type unreadableDirReader struct {
  ProjectInputReader
}

func (unreadableDirReader) Lstat(string) (os.FileInfo, error) { return fakeDirInfo{}, nil }
func (unreadableDirReader) ReadDir(string) ([]os.DirEntry, error) {
  return nil, errors.New("read dir denied")
}

type fakeDirInfo struct{}

func (fakeDirInfo) Name() string       { return "dir" }
func (fakeDirInfo) Size() int64        { return 0 }
func (fakeDirInfo) Mode() fs.FileMode  { return fs.ModeDir | 0o755 }
func (fakeDirInfo) ModTime() time.Time { return time.Time{} }
func (fakeDirInfo) IsDir() bool        { return true }
func (fakeDirInfo) Sys() any           { return nil }
