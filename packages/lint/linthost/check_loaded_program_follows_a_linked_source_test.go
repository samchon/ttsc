package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestCheckLoadedProgramFollowsALinkedSource verifies a borrowed check does not
// keep the physical path of a source that became a link (#2174).
//
// An incomplete report, and a report that names another path before that
// source, confirmed the old directory and left the file in its plain set, so
// the next answer was the link itself.
//
//  1. Resolve two files in one directory, then replace one of them with a link.
//  2. Report the change incompletely, and again after a non-source name.
//  3. Require the path that following the link gives, and keep the other file.
//
// @evidence contracts/testing.md#behavioral-verification The borrowed path index answers a temporary file before and after it becomes a link.
// @evidence contracts/testing.md#independent-expectations The fixture chooses the link target; the expected path is that target.
// @evidence contracts/testing.md#distinguishing-cases An incomplete report, a non-source name and a source in an unknown directory each hide the file in a different way.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the case is left out where the system does not permit a file link.
func TestCheckLoadedProgramFollowsALinkedSource(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  dir := filepath.Join(root, "src")
  file, kept := filepath.Join(dir, "a.ts"), filepath.Join(dir, "kept.ts")
  target := filepath.Join(root, "other", "b.ts")
  writeFile(t, file, "export const a = 1;\n")
  writeFile(t, kept, "export const kept = 1;\n")
  writeFile(t, target, "export const b = 1;\n")

  state := &LoadedProgramCheckState{}
  prepare := func() *physicalPaths {
    t.Helper()
    index := newPhysicalPaths()
    index.prepare([]string{file, kept}, 1)
    state.physicalPaths = index
    return index
  }
  index := prepare()
  replaced := state.followPhysicalPaths(true, []string{filepath.Join(root, "missing", "a.ts")})
  if replaced == index || len(replaced.directories) != 0 {
    t.Fatal("a source in an unknown directory kept directory answers")
  }

  index = prepare()
  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, file); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  // The incomplete report names nothing, so no file can be forgotten by name.
  state.physicalPaths = index
  state.followPhysicalPaths(false, nil)
  if got, want := state.physicalPaths.resolve(file), realProjectPath(target); got != want {
    t.Fatalf("incomplete report resolved %s to %s, want %s", file, got, want)
  }

  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  writeFile(t, file, "export const a = 1;\n")
  index = prepare()
  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, file); err != nil {
    t.Fatal(err)
  }
  state.physicalPaths = index
  if got := state.followPhysicalPaths(true, []string{filepath.Join(root, "notes.md"), file}); got != index {
    t.Fatal("a non-source name dropped the directory answers")
  }
  if got, want := index.resolve(file), realProjectPath(target); got != want {
    t.Fatalf("non-source report resolved %s to %s, want %s", file, got, want)
  }
  if got, want := index.resolve(kept), kept; got != want {
    t.Fatalf("untouched file resolved to %s, want %s", got, want)
  }
}
