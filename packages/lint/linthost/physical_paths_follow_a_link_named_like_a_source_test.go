package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsFollowALinkNamedLikeASource verifies that a report of a
// directory link with the name of a source moves the paths that lead through it.
//
// The index took such a name, as of the package chart.js, for a source file. A
// directory reached through the link by another one so kept its old physical
// path, because the reported name covers neither of its two paths.
//
//  1. Reach a source through a link to another link, which is named like a
//     source and lies beside a source.
//  2. Move the middle link and report it, and require the new target.
//  3. Edit the source beside it, and require one question about that file.
//
// @evidence contracts/testing.md#behavioral-verification The index follows reports over a temporary tree with two native directory links.
// @evidence contracts/testing.md#independent-expectations The fixture chooses both targets of the middle link.
// @evidence contracts/testing.md#distinguishing-cases A directory link with the suffix of a source separates from the source beside it, whose report confirms no directory.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary tree.
func TestPhysicalPathsFollowALinkNamedLikeASource(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  first, second := filepath.Join(root, "first"), filepath.Join(root, "second")
  main, middle, outer := filepath.Join(root, "app", "main.ts"), filepath.Join(root, "app", "chart.js"), filepath.Join(root, "outer")
  for _, path := range []string{main, filepath.Join(first, "one.ts"), filepath.Join(second, "one.ts")} {
    writeFile(t, path, "export {};\n")
  }
  linkWorkspaceDirectory(t, middle, first)
  linkWorkspaceDirectory(t, outer, middle)
  t.Cleanup(func() {
    _ = os.Remove(outer)
    _ = os.Remove(middle)
  })

  linked := filepath.Join(outer, "one.ts")
  index := newPhysicalPaths()
  index.prepare([]string{main, linked}, 1)
  if got, want := index.resolve(linked), filepath.Join(first, "one.ts"); got != want {
    t.Fatalf("%s resolved to %s, want %s", linked, got, want)
  }

  if err := os.Remove(middle); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, middle, second)
  if !index.follow(true, []string{middle}) {
    t.Fatal("a moved link moved no answer")
  }
  index.prepare([]string{main, linked}, 1)
  if got, want := index.resolve(linked), filepath.Join(second, "one.ts"); got != want {
    t.Fatalf("%s resolved to %s after the link moved, want %s", linked, got, want)
  }

  work := index.work
  moved := index.follow(true, []string{main})
  work.files++
  if moved || index.work != work {
    t.Fatalf("an edit moved = %t after the path questions %+v, want false and %+v", moved, index.work, work)
  }
}
