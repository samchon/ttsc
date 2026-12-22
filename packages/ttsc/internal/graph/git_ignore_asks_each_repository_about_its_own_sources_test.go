package graph

import (
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "testing"
)

// TestGitIgnoreAsksEachRepositoryAboutItsOwnSources verifies which repository
// is asked about which source, how the question and the answer are written and
// which files decide the answer, without starting Git.
//
// One command for all sources ended at the first path outside the project's
// repository and left the later ones unanswered (samchon/ttsc#2353).
//
//  1. Author a repository with a submodule inside it, a linked worktree beside it
//     and a directory no repository holds.
//  2. Group the sources of a graph over all four.
//  3. List the files that decide the answer for each.
//  4. Write a question and read answers.
//
// @evidence contracts/testing.md#behavioral-verification The production source list, grouping, input list, query and answer functions run over real directories and authored Git files.
// @evidence contracts/testing.md#independent-expectations The fixture's .git entries decide each owner, and Git's documented layout (gitdir and commondir files, info/exclude, index, a .gitignore per directory) and -z protocol are written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A plain repository, a submodule, a linked worktree and an unowned directory contrast; one file declares two nodes, one node has no file and one is a bundled library.
// @evidence contracts/testing.md#execution-ownership Pure in-process calls over the test's own temporary directory; nothing is started.
func TestGitIgnoreAsksEachRepositoryAboutItsOwnSources(t *testing.T) {
  base := t.TempDir()
  at := func(parts ...string) string { return filepath.Join(append([]string{base}, parts...)...) }
  write := func(content string, parts ...string) string {
    t.Helper()
    file := at(parts...)
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  write("ref: refs/heads/main\n", "app", ".git", "HEAD")
  write("gitdir: ../../.git/modules/lib\n", "app", "vendor", "lib", ".git")
  write("ref: refs/heads/main\n", "app", ".git", "modules", "lib", "HEAD")
  write("gitdir: "+at("app", ".git", "worktrees", "side")+"\n", "side", ".git")
  write("../..\n", "app", ".git", "worktrees", "side", "commondir")

  owned := write("", "app", "src", "a.ts")
  odd := at("app", "src", "deep", "two words.ts")
  submodule := write("", "app", "vendor", "lib", "index.ts")
  linked := write("", "side", "index.ts")
  loose := write("", "loose", "index.ts")
  sources := PhysicalSources(&Graph{Nodes: map[string]*Node{
    "a": {File: owned},
    "b": {File: owned},
    "c": {File: odd},
    "d": {File: submodule},
    "e": {File: linked},
    "f": {File: loose},
    "g": {},
    "h": {File: "bundled:///libs/lib.es5.d.ts"},
  }})

  // A temporary directory below somebody's repository belongs to it.
  outer := newGitRepositories().top(base)
  groups := newGitRepositories().group(sources)
  want := map[string][]string{
    at("app"):                  {owned, odd},
    at("app", "vendor", "lib"): {submodule},
    at("side"):                 {linked},
    outer:                      {loose},
  }
  if !reflect.DeepEqual(groups, want) {
    t.Errorf("groups=%v want=%v", groups, want)
  }

  for _, scene := range []struct {
    file   string
    inputs []string
  }{
    {odd, []string{
      at("app", ".git", "index"),
      at("app", ".git", "info", "exclude"),
      at("app", ".gitignore"),
      at("app", "src", ".gitignore"),
      at("app", "src", "deep", ".gitignore"),
    }},
    {submodule, []string{
      at("app", ".git", "modules", "lib", "index"),
      at("app", ".git", "modules", "lib", "info", "exclude"),
      at("app", "vendor", "lib", ".gitignore"),
    }},
    {linked, []string{
      at("app", ".git", "info", "exclude"),
      at("app", ".git", "worktrees", "side", "index"),
      at("side", ".gitignore"),
    }},
  } {
    slices.Sort(scene.inputs)
    if inputs := GitIgnoreInputs([]string{scene.file}); !slices.Equal(inputs, scene.inputs) {
      t.Errorf("%s is decided by %v, want %v", scene.file, inputs, scene.inputs)
    }
  }
  if inputs := GitIgnoreInputs([]string{loose}); outer == "" && !slices.Contains(inputs, at("loose", ".git")) {
    t.Errorf("a new repository would go unseen: %v", inputs)
  }

  newline := "/work/two\nlines.ts"
  if query := gitIgnoreQuery([]string{"/work/a.ts", newline}); query != "/work/a.ts\x00"+newline+"\x00" {
    t.Errorf("query=%q", query)
  }
  if answer := gitIgnoredAnswer("/work/a.ts\x00" + newline + "\x00"); !slices.Equal(answer, []string{"/work/a.ts", newline}) {
    t.Errorf("answer=%q", answer)
  }
  if answer := gitIgnoredAnswer(""); len(answer) != 0 {
    t.Errorf("an empty answer named %q", answer)
  }
}
