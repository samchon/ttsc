//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsShareAliasReports verifies that reports under several
// directory names invalidate one physical entry and its descendants (#3231).
//
//  1. Report the same two ordinary sources through every directory alias.
//  2. Replace a source-named directory and report only its alias.
//  3. Turn one ordinary source into a link and inspect each spelling again.
//
// @evidence contracts/testing.md#behavioral-verification The path index follows complete reports and publishes the current answers after each change.
// @evidence contracts/testing.md#independent-expectations Two distinct files need two questions. A replacement directory has only the new file. The authored link fixes the target of every spelling.
// @evidence contracts/testing.md#distinguishing-cases An unchanged file can settle every spelling. A link needs fresh answers. A child indexed only by its physical name exposes lexical-only invalidation.
// @evidence contracts/testing.md#execution-ownership This Go unit owns one temporary tree and in-process links or junctions. It starts no watcher.
func TestPhysicalPathsShareAliasReports(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  dir := filepath.Join(root, "src")
  branch := filepath.Join(dir, "chart.js")
  prior := filepath.Join(branch, "before.ts")
  next := filepath.Join(branch, "after.ts")
  main := filepath.Join(dir, "main.ts")
  for _, file := range []string{main, filepath.Join(dir, "extra.ts"), prior} {
    writeFile(t, file, "export {};\n")
  }
  parents := []string{dir}
  for i := range 8 {
    alias := filepath.Join(root, fmt.Sprintf("link%d", i))
    linkWorkspaceDirectory(t, alias, dir)
    t.Cleanup(func() { _ = os.Remove(alias) })
    parents = append(parents, alias)
  }
  var reported []string
  for _, parent := range parents {
    reported = append(reported, filepath.Join(parent, "main.ts"), filepath.Join(parent, "extra.ts"))
  }
  index := newPhysicalPaths()
  index.prepare(append(reported, prior), 2)
  before := index.work.files
  if index.follow(true, reported) {
    t.Fatal("an ordinary edit moved a path")
  }
  index.current()
  if calls := index.work.files - before; calls != 2 {
    t.Errorf("repeated physical file questions: got %d, want 2", calls)
  }

  if err := os.Rename(branch, filepath.Join(root, "old")); err != nil {
    t.Fatal(err)
  }
  writeFile(t, next, "export {};\n")
  index.follow(true, []string{filepath.Join(parents[1], "chart.js")})
  index.prepare(append(reported, next), 2)
  if _, retained := index.known(prior); retained {
    t.Error("kept a replaced directory listing")
  }
  if got, ok := index.known(next); !ok || got != next {
    t.Errorf("replacement member resolved to %q, known=%t", got, ok)
  }

  if err := os.Remove(main); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, main, branch)
  t.Cleanup(func() { _ = os.Remove(main) })
  if !index.follow(true, reported) {
    t.Fatal("a new link left every path unchanged")
  }
  index.current()
  for _, parent := range parents {
    if got, ok := index.known(filepath.Join(parent, "main.ts")); !ok || got != branch {
      t.Errorf("link under %s resolved to %q, known=%t", parent, got, ok)
    }
  }
}
