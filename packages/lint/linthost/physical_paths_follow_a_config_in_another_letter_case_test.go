package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsFollowAConfigInAnotherLetterCase verifies that a config
// renamed in letter case alone answers as a new index would.
//
// Windows still finds the config under its old name, as a regular file that the
// listing holds. The index took that for proof that nothing moved, although the
// physical path there has the letter case of the entry.
//
//  1. Resolve a config beside a source.
//  2. Rename it to another letter case and back, and report both names.
//  3. Require the path that following the whole path gives.
//
// @evidence contracts/testing.md#behavioral-verification The index follows reported renames in a temporary directory.
// @evidence contracts/testing.md#independent-expectations realProjectPath reads the disk again without the index, on every system.
// @evidence contracts/testing.md#distinguishing-cases The changed letter case and the original one, asked under one name.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary directory.
func TestPhysicalPathsFollowAConfigInAnotherLetterCase(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  source, config, upper := filepath.Join(root, "a.ts"), filepath.Join(root, "tsconfig.json"), filepath.Join(root, "TSConfig.json")
  writeFile(t, source, "export {};\n")
  writeFile(t, config, "{}\n")
  index := newPhysicalPaths()
  index.prepare([]string{source}, 1)
  if got := index.resolve(config); got != config {
    t.Fatalf("the config resolved to %s, want %s", got, config)
  }
  for _, step := range [][2]string{{config, upper}, {upper, config}} {
    if err := os.Rename(step[0], step[1]); err != nil {
      t.Fatal(err)
    }
    index.follow(true, step[:])
    if got, want := index.resolve(config), realProjectPath(config); got != want {
      t.Fatalf("the config renamed to %s resolved to %s, want %s", step[1], got, want)
    }
  }
}
