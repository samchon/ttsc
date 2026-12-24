package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsFollowEveryReportedName verifies that a complete report which
// names a config, or only the directory of a source, drops the listing that name
// can have changed.
//
// The index forgot only sources by name. Any other name kept the listing of its
// directory, so a config or a source that had become a link still answered itself.
//
//  1. Name a replaced directory and a directory named like a source file, and
//     require a new listing of the directories they cover alone.
//  2. Name a file that covers nothing, and require no listing.
//  3. Turn a config beside a source into a link and name the config.
//  4. Put a linked source into a replaced directory and name the directory.
//
// @evidence contracts/testing.md#behavioral-verification The index answers a temporary tree after each reported change.
// @evidence contracts/testing.md#independent-expectations The fixture chooses each link target. The counts follow from the known directories that each name covers.
// @evidence contracts/testing.md#distinguishing-cases A directory, a directory with the suffix of a source, a config and a note separate the names that cover a listing from the one that does not.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the cases that need a file link are left out where the system does not permit one.
func TestPhysicalPathsFollowEveryReportedName(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  source, chart := filepath.Join(root, "pkg", "src"), filepath.Join(root, "pkg", "chart.js")
  config := filepath.Join(root, "pkg", "tsconfig.json")
  file, target := filepath.Join(source, "a.ts"), filepath.Join(root, "other", "b.ts")
  sharedConfig := filepath.Join(root, "other", "tsconfig.json")
  files := []string{filepath.Join(root, "pkg", "index.ts"), file, filepath.Join(chart, "index.ts")}
  for _, path := range append([]string{config, target, sharedConfig}, files...) {
    writeFile(t, path, "{}\n")
  }

  index := newPhysicalPaths()
  index.prepare(files, 1)
  for _, step := range []struct {
    named    string
    listings int
  }{
    {source, 1},
    {chart, 1},
    {filepath.Join(root, "pkg"), 3},
    {filepath.Join(root, "notes.md"), 0},
  } {
    before := index.work.listings
    index.follow(true, []string{step.named})
    index.prepare(files, 1)
    if got := index.work.listings - before; got != step.listings {
      t.Fatalf("a report of %s listed %d directories, want %d", step.named, got, step.listings)
    }
  }
  if got := index.resolve(config); got != config {
    t.Fatalf("the config resolved to %s, want %s", got, config)
  }

  if err := os.Remove(config); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(sharedConfig, config); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  index.follow(true, []string{config})
  if got := index.resolve(config); got != sharedConfig {
    t.Fatalf("the linked config resolved to %s, want %s", got, sharedConfig)
  }

  if err := os.RemoveAll(source); err != nil {
    t.Fatal(err)
  }
  if err := os.Mkdir(source, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, file); err != nil {
    t.Fatal(err)
  }
  index.follow(true, []string{source})
  if got := index.resolve(file); got != target {
    t.Fatalf("the source in a replaced directory resolved to %s, want %s", got, target)
  }
}
