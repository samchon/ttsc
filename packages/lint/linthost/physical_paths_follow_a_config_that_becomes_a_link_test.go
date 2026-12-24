package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsFollowAConfigThatBecomesALink verifies that a report of a
// name that is no source withdraws the answers the name can move, whether it
// became a link or a regular file.
//
// A name under another path of a known directory left the listing of that
// directory as it was, so a config that had become a link still answered itself.
//
//  1. Turn a config into a link and back. Report it by its own name, in a
//     generation without an answer, and by another path of its directory.
//  2. Require the target, and then the config again without a question about a
//     directory.
//  3. Turn the middle of a chain into a regular file, and require the source that
//     led through it to answer that file.
//
// @evidence contracts/testing.md#behavioral-verification The index follows reports over a temporary tree with real file and directory links.
// @evidence contracts/testing.md#independent-expectations The fixture chooses each link target and replaces each link itself.
// @evidence contracts/testing.md#distinguishing-cases A known answer, no answer and an unknown directory separate what the index can find by the name alone.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the case is left out where the system does not permit a file link.
func TestPhysicalPathsFollowAConfigThatBecomesALink(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
  source, config, shared := at("pkg/a.ts"), at("pkg/tsconfig.json"), at("other/tsconfig.json")
  linked, middle, target := at("pkg/linked.ts"), at("middle.txt"), at("other/b.ts")
  for _, path := range []string{source, config, shared, target} {
    writeFile(t, path, "{}\n")
  }
  link := func(path, target string) error {
    if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    return os.Symlink(target, path)
  }
  if err := link(middle, target); err != nil {
    t.Skipf("file links are not permitted here: %v", err)
  }
  if err := link(linked, middle); err != nil {
    t.Fatal(err)
  }
  regular := func(path string) {
    t.Helper()
    if err := os.Remove(path); err != nil {
      t.Fatal(err)
    }
    writeFile(t, path, "{}\n")
  }
  alias := at("alias")
  linkWorkspaceDirectory(t, alias, at("pkg"))
  t.Cleanup(func() { _ = os.Remove(alias) })

  index := newPhysicalPaths()
  index.prepare([]string{source, linked}, 1)
  require := func(step, path, want string) {
    t.Helper()
    if got := index.resolve(path); got != want {
      t.Fatalf("%s: %s resolved to %s, want %s", step, path, got, want)
    }
  }
  for _, step := range []struct {
    name    string
    prepare func()
    named   string
  }{
    {"its own name", func() {}, config},
    {"a generation without an answer", index.advance, config},
    {"another path of its directory", func() {}, filepath.Join(alias, "tsconfig.json")},
  } {
    require(step.name, config, config)
    step.prepare()
    if err := link(config, shared); err != nil {
      t.Fatal(err)
    }
    index.follow(true, []string{step.named})
    require(step.name, config, shared)

    components := index.work.components
    regular(config)
    index.follow(true, []string{step.named})
    require(step.name, config, config)
    if got := index.work.components - components; got != 0 {
      t.Fatalf("%s: a regular file took %d questions about directories", step.name, got)
    }
  }

  require("a chain", linked, target)
  regular(middle)
  if !index.follow(true, []string{middle}) {
    t.Fatal("a source whose link ends elsewhere now moved no answer")
  }
  require("a chain cut in the middle", linked, middle)
}
