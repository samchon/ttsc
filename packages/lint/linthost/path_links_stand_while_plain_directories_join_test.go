//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPathLinksStandWhilePlainDirectoriesJoin verifies that a directory without
// a link leaves the links of the index settled, and that one with a link does not.
//
// Each workspace package adds the directory of its config and then asks for the
// links. Every added directory made that a walk over all directories.
//
//  1. Prepare one source and ask for the links.
//  2. Resolve a config in another plain directory, and require settled links.
//  3. Resolve a config below a directory link, and require the links to name it.
//
// @evidence contracts/testing.md#behavioral-verification The index resolves configs of a temporary tree with a native directory link and answers its links.
// @evidence contracts/testing.md#independent-expectations The fixture chooses which directory is a link and where it leads.
// @evidence contracts/testing.md#distinguishing-cases A plain directory, which no link can name, separates from a linked one that joins the same way.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary tree.
func TestPathLinksStandWhilePlainDirectoriesJoin(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  source, plain, link := filepath.Join(root, "src", "a.ts"), filepath.Join(root, "plain"), filepath.Join(root, "link")
  writeFile(t, source, "export {};\n")
  writeFile(t, filepath.Join(plain, "tsconfig.json"), "{}\n")
  linkWorkspaceDirectory(t, link, plain)
  t.Cleanup(func() { _ = os.Remove(link) })

  index := newPhysicalPaths()
  index.prepare([]string{source}, 1)
  if links := index.current(); links != nil {
    t.Fatalf("a source without a link gave %+v", links)
  }
  config := filepath.Join(plain, "tsconfig.json")
  if got := index.resolve(config); got != config || !index.settled {
    t.Fatalf("a plain config resolved to %s with settled links = %t, want %s and true", got, index.settled, config)
  }
  if got := index.resolve(filepath.Join(link, "tsconfig.json")); got != config {
    t.Fatalf("the config below the link resolved to %s, want %s", got, config)
  }
  if links := index.current(); links.directory(link) != plain {
    t.Fatalf("the links are %+v, want %s to lead to %s", links, link, plain)
  }
}
