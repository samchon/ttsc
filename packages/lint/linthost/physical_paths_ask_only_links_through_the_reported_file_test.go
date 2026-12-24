package linthost

import (
  "maps"
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsAskOnlyLinksThroughTheReportedFile verifies that a report
// resolves again the links that lead through the named file, and no other link.
//
// Every report dropped the answers of all links. A project whose sources are
// links so resolved each of them again after every edit.
//
//  1. Prepare a plain source, a link to a shared file, a link to that link, and a
//     link to another file.
//  2. Report edits, alone and together, and require only the named files and the
//     links through them to be asked. Each answer stands.
//  3. Turn the shared file into a link, and require the two links to follow it.
//
// @evidence contracts/testing.md#behavioral-verification The index follows reports over a temporary tree with real file links.
// @evidence contracts/testing.md#independent-expectations The fixture chooses each link target. The questions follow from which links end at the named file.
// @evidence contracts/testing.md#distinguishing-cases A plain source, a link in the middle of a chain, the shared file and another link separate what each name can move.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the case is left out where the system does not permit a file link.
func TestPhysicalPathsAskOnlyLinksThroughTheReportedFile(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
  edited, direct, chained, separate := at("src/edited.ts"), at("src/direct.ts"), at("src/chained.ts"), at("src/separate.ts")
  shared, other := at("shared/shared.ts"), at("other/other.ts")
  for _, path := range []string{edited, shared, other} {
    writeFile(t, path, "export {};\n")
  }
  for _, link := range [][2]string{{direct, shared}, {chained, direct}, {separate, other}} {
    if err := os.Symlink(link[1], link[0]); err != nil {
      t.Skipf("file links are not permitted here: %v", err)
    }
  }

  index := newPhysicalPaths()
  index.prepare([]string{edited, direct, chained, separate, shared}, 1)
  answers := map[string]string{direct: shared, chained: shared, separate: other}
  for _, step := range []struct {
    name    string
    changed []string
    files   int
  }{
    {"an edit of a plain source", []string{edited}, 1},
    {"an edit of the shared file", []string{shared}, 3},
    {"an edit under the name of a link", []string{direct}, 2},
    {"both edits at once", []string{edited, separate}, 2},
  } {
    before := index.work.files
    moved := index.follow(true, step.changed)
    if got := index.work.files - before; moved || got != step.files || !maps.Equal(index.files, answers) {
      t.Fatalf("%s: moved = %t after %d questions with the answers %v, want false, %d and %v",
        step.name, moved, got, index.files, step.files, answers)
    }
  }

  if err := os.Remove(shared); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(other, shared); err != nil {
    t.Fatal(err)
  }
  if !index.follow(true, []string{shared}) {
    t.Fatal("a file that became a link moved no answer")
  }
  for _, path := range []string{direct, chained, separate, shared} {
    if got := index.resolve(path); got != other {
      t.Fatalf("%s resolved to %s, want %s", path, got, other)
    }
  }
}
