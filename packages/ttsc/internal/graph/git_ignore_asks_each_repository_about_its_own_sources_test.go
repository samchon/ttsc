package graph

import (
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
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
//  4. Ask about one source per repository while Git answers, finds nothing, stops
//     midway or is not installed for one of them.
//  5. Write a question and read answers.
//
// @evidence contracts/testing.md#behavioral-verification The production source list, grouping, input list, query and answer functions run over real directories and authored Git files.
// @evidence contracts/testing.md#independent-expectations The fixture's .git entries decide each owner, and Git's documented layout (gitdir and commondir files, info/exclude, index, a .gitignore per directory) and -z protocol are written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A plain repository, a submodule, a linked worktree and an unowned directory contrast; one file declares two nodes, one node has no file and one is a bundled library. Each way a Git command ends is told apart, beside repositories that answered.
// @evidence contracts/testing.md#execution-ownership Pure in-process calls over the test's owned temporary directory; nothing is started.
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
    file     string
    worktree string
    inputs   []string
  }{
    {odd, at("app"), []string{
      at("app", ".git", "index"),
      at("app", ".git", "info", "exclude"),
      at("app", ".gitignore"),
      at("app", "src", ".git"),
      at("app", "src", ".gitignore"),
      at("app", "src", "deep", ".git"),
      at("app", "src", "deep", ".gitignore"),
    }},
    {submodule, at("app", "vendor", "lib"), []string{
      at("app", ".git", "modules", "lib", "index"),
      at("app", ".git", "modules", "lib", "info", "exclude"),
      at("app", "vendor", "lib", ".gitignore"),
    }},
    {linked, at("side"), []string{
      at("app", ".git", "info", "exclude"),
      at("app", ".git", "worktrees", "side", "index"),
      at("side", ".gitignore"),
    }},
  } {
    slices.Sort(scene.inputs)
    if inputs, worktrees := GitIgnoreInputs([]string{scene.file}); !slices.Equal(inputs, scene.inputs) ||
      !slices.Equal(worktrees, []string{scene.worktree}) {
      t.Errorf("%s is decided by %v in %v, want %v", scene.file, inputs, worktrees, scene.inputs)
    }
  }
  if inputs, _ := GitIgnoreInputs([]string{loose}); outer == "" && !slices.Contains(inputs, at("loose", ".git")) {
    t.Errorf("a new repository would go unseen: %v", inputs)
  }

  // Each repository is asked once, about its owned files, and every way Git can
  // end leaves the other repositories' answers alone.
  type question struct {
    top   string
    files string
  }
  for _, answer := range []struct {
    name    string
    out     string
    err     error
    ignored []string
  }{
    {"matches", owned + "\x00", nil, []string{owned}},
    {"no match", "", errors.New("exit status 1"), nil},
    {"stopped after one path", owned + "\x00", errors.New("exit status 128"), []string{owned}},
    {"not installed", "", exec.ErrNotFound, nil},
  } {
    asked := []question{}
    ignored := GitIgnoredPaths([]string{owned, submodule, linked, loose}, func(arguments []string, input string) ([]byte, error) {
      if len(arguments) != 5 || arguments[0] != "-C" || !slices.Equal(arguments[2:], []string{"check-ignore", "--stdin", "-z"}) {
        t.Fatalf("Git was asked %q", arguments)
      }
      asked = append(asked, question{arguments[1], input})
      if input == owned+"\x00" {
        return []byte(answer.out), answer.err
      }
      return []byte(input), nil
    })
    slices.SortFunc(asked, func(a, b question) int { return strings.Compare(a.top, b.top) })
    want := []question{
      {at("app"), owned + "\x00"},
      {at("app", "vendor", "lib"), submodule + "\x00"},
      {at("side"), linked + "\x00"},
    }
    if outer == "" && !slices.Equal(asked, want) {
      t.Errorf("%s: asked %q, want %q", answer.name, asked, want)
    }
    for _, file := range []string{owned, submodule, linked} {
      if ignored[file] != (file != owned || slices.Contains(answer.ignored, owned)) {
        t.Errorf("%s: %s ignored=%v", answer.name, file, ignored[file])
      }
    }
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
