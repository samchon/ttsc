//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPathLinksStandUntilAPathMoves verifies that the index describes its links
// by one value, which stands through edits and names what a moved link moved.
//
//  1. Resolve one source under its directory and under a link to that directory,
//     and ask for two directories that patterns could be relative to.
//  2. Report an edit of the source. Require one question and the same value.
//  3. Move the link, and require only the source below it to have moved.
//  4. Require no value at all from an index without a link.
//
// @evidence contracts/testing.md#behavioral-verification The index answers a temporary tree with a native directory link before and after the reported changes.
// @evidence contracts/testing.md#independent-expectations The fixture chooses both targets of the link and which names lie below it.
// @evidence contracts/testing.md#distinguishing-cases An edit, which must cost one question under two names, separates from a moved link, and a linked directory from a plain one.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary tree.
func TestPathLinksStandUntilAPathMoves(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  first, second, link := filepath.Join(root, "first"), filepath.Join(root, "second"), filepath.Join(root, "link")
  for _, directory := range []string{first, second} {
    writeFile(t, filepath.Join(directory, "a.ts"), "export {};\n")
  }
  linkWorkspaceDirectory(t, link, first)
  t.Cleanup(func() { _ = os.Remove(link) })
  plain, linked := filepath.Join(first, "a.ts"), filepath.Join(link, "a.ts")

  index := newPhysicalPaths()
  index.prepare([]string{plain, linked}, 1)
  for range 2 {
    if index.base(link) != first || index.base(root) != root || index.work.bases != 1 {
      t.Fatalf("the pattern directories took %d questions and gave %v", index.work.bases, index.bases)
    }
  }
  before := index.current()
  if before.file(linked) != plain || before.file(plain) != plain || before.directory(link) != first || len(before.Files) != 0 {
    t.Fatalf("the links are %+v", before)
  }

  work := index.work
  index.follow(true, []string{plain})
  work.files++
  if after := index.current(); after != before || index.work != work {
    t.Fatalf("an edit gave the links %+v after %+v, want %+v after %+v", after, index.work, before, work)
  }

  if err := os.Remove(link); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, link, second)
  index.follow(true, []string{link})
  index.prepare([]string{plain, linked}, 1)
  moved := index.current().movedSince(before, nil)
  if moved == nil || !moved(linked) || moved(plain) {
    t.Fatalf("the moved link gave %+v after %+v", index.current(), before)
  }

  unlinked := newPhysicalPaths()
  unlinked.prepare([]string{plain}, 1)
  unlinked.base(root)
  if links := unlinked.current(); links != nil || links.movedSince(nil, nil) != nil {
    t.Fatalf("a tree without links gave %+v", links)
  }
}
