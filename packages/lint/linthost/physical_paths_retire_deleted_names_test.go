//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsRetireDeletedNames verifies that a directory listing stays
// bounded when each generation replaces a file beside a stable source (#3334).
//
//  1. Prepare a directory through its physical name and an alias.
//  2. Replace the generated file repeatedly and require one shared listing.
//  3. Refresh beside a pending edit and a new link, then resolve both.
//
// @evidence contracts/testing.md#behavioral-verification The resident index follows complete reports, prepares current sources and publishes their paths.
// @evidence contracts/testing.md#independent-expectations The fixture keeps two ordinary files in one physical directory. Both spellings must share the read and reach the authored target.
// @evidence contracts/testing.md#distinguishing-cases Rotation drops deleted names. A pending edit must stay unresolved, and a replacement link needs an exceptional answer.
// @evidence contracts/testing.md#execution-ownership This Go unit uses a temporary directory and native links or junctions without launching a host.
func TestPhysicalPathsRetireDeletedNames(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  dir, alias := filepath.Join(root, "src"), filepath.Join(root, "alias")
  main, linked := filepath.Join(dir, "main.ts"), filepath.Join(alias, "main.ts")
  old := filepath.Join(dir, "gen0.ts")
  writeFile(t, main, "export {};\n")
  writeFile(t, old, "export {};\n")
  linkWorkspaceDirectory(t, alias, dir)
  t.Cleanup(func() { _ = os.Remove(alias) })
  index := newPhysicalPaths()
  index.prepare([]string{main, linked, old}, 2)

  for i := 1; i <= 8; i++ {
    if err := os.Remove(old); err != nil {
      t.Fatal(err)
    }
    name := fmt.Sprintf("gen%d.ts", i)
    next := filepath.Join(dir, name)
    writeFile(t, next, "export {};\n")
    before := index.work
    index.follow(true, []string{old, next})
    index.prepare([]string{main, linked, next}, 2)
    index.current()
    for _, parent := range []string{dir, alias} {
      plain := index.directories[parent].plain
      if len(plain) != 2 || !plain["main.ts"] || !plain[name] {
        t.Fatalf("listing retained a deleted source under %s: %v", parent, plain)
      }
    }
    if index.work.listings != before.listings+1 || index.work.files != before.files+1 {
      t.Fatalf("one replacement changed path work from %+v to %+v", before, index.work)
    }
    old = next
  }

  if err := os.Remove(old); err != nil {
    t.Fatal(err)
  }
  target := filepath.Join(root, "target")
  writeFile(t, filepath.Join(target, "index.ts"), "export {};\n")
  linkWorkspaceDirectory(t, old, target)
  t.Cleanup(func() { _ = os.Remove(old) })
  index.forget(main, old)
  added := filepath.Join(dir, "added.ts")
  writeFile(t, added, "export {};\n")
  index.resolve(added)
  for _, file := range []string{main, linked} {
    if _, known := index.known(file); known {
      t.Fatalf("a sibling joined and settled the pending edit of %s", file)
    }
  }
  links := index.current()
  for _, parent := range []string{dir, alias} {
    file := filepath.Join(parent, filepath.Base(old))
    if got := links.file(file); got != target {
      t.Fatalf("replacement link %s resolved to %s, want %s", file, got, target)
    }
  }
}
