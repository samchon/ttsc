package graph

import (
  "errors"
  "os/exec"
  "reflect"
  "slices"
  "testing"
)

// TestGitIgnoreAsksEachRepositoryAboutItsOwnSources verifies which repository
// is asked about which source and which files decide the answer, without
// starting Git.
//
// One command for all sources ended at the first path outside the project's
// repository and left the later ones unanswered (samchon/ttsc#2353).
//
//  1. Group the sources of a graph over a repository, its submodule, its linked
//     worktree and a directory no repository holds.
//  2. List the files that decide the answer for each.
//  3. Ask about one source per repository while Git answers, finds nothing, stops
//     midway or is not installed for one of them. The project is the root of the
//     first, so no submodule may be asked about it (samchon/ttsc#2820).
//
// @evidence contracts/testing.md#behavioral-verification The production source list, grouping, input list and question functions run over real directories and authored Git files.
// @evidence contracts/testing.md#independent-expectations The fixture's .git entries decide each owner, and Git's documented layout (gitdir and commondir files, info/exclude, index, a .gitignore per directory) is written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A plain repository, a submodule, a linked worktree and an unowned directory contrast; one file declares two nodes, one node has no file and one is a bundled library. Each way a Git command ends is told apart, beside repositories that answered. The project's own folder, the text of a question and links have cases of their own.
// @evidence contracts/testing.md#execution-ownership In-process calls over the test's owned temporary directory; no process starts.
func TestGitIgnoreAsksEachRepositoryAboutItsOwnSources(t *testing.T) {
  f := newIgnoreFixture(t)
  odd := f.at("app", "src", "deep", "two words.ts")
  sources := PhysicalSources(&Graph{Nodes: map[string]*Node{
    "a": {File: f.owned},
    "b": {File: f.owned},
    "c": {File: odd},
    "d": {File: f.submodule},
    "e": {File: f.linked},
    "f": {File: f.loose},
    "g": {},
    "h": {File: "bundled:///libs/lib.es5.d.ts"},
  }})

  // A temporary directory below somebody's repository belongs to it.
  outer := newGitRepositories().top(f.base)
  groups, _ := newGitRepositories().group(sources)
  want := map[string][]string{
    f.at("app"):                  {f.owned, odd},
    f.at("app", "vendor", "lib"): {f.submodule},
    f.at("side"):                 {f.linked},
    outer:                        {f.loose},
  }
  if !reflect.DeepEqual(groups, want) {
    t.Errorf("groups=%v want=%v", groups, want)
  }

  for _, scene := range []struct {
    file     string
    worktree string
    inputs   []string
  }{
    {odd, f.at("app"), []string{
      f.at("app", ".git", "index"),
      f.at("app", ".git", "info", "exclude"),
      f.at("app", ".gitignore"),
      f.at("app", "src", ".git"),
      f.at("app", "src", ".gitignore"),
      f.at("app", "src", "deep", ".git"),
      f.at("app", "src", "deep", ".gitignore"),
    }},
    {f.submodule, f.at("app", "vendor", "lib"), []string{
      f.at("app", ".git", "modules", "lib", "index"),
      f.at("app", ".git", "modules", "lib", "info", "exclude"),
      f.at("app", "vendor", "lib", ".gitignore"),
    }},
    {f.linked, f.at("side"), []string{
      f.at("app", ".git", "info", "exclude"),
      f.at("app", ".git", "worktrees", "side", "index"),
      f.at("side", ".gitignore"),
    }},
  } {
    slices.Sort(scene.inputs)
    if inputs, worktrees := GitIgnoreInputs([]string{scene.file}); !slices.Equal(inputs, scene.inputs) ||
      !slices.Equal(worktrees, []string{scene.worktree}) {
      t.Errorf("%s is decided by %v in %v, want %v", scene.file, inputs, worktrees, scene.inputs)
    }
  }
  if inputs, _ := GitIgnoreInputs([]string{f.loose}); outer == "" && !slices.Contains(inputs, f.at("loose", ".git")) {
    t.Errorf("a new repository would go unseen: %v", inputs)
  }

  // Each repository is asked once, about its owned files, and every way Git can
  // end leaves the other repositories' answers alone.
  for _, answer := range []struct {
    name    string
    out     string
    err     error
    ignored []string
  }{
    {"matches", f.owned + "\x00", nil, []string{f.owned}},
    {"no match", "", errors.New("exit status 1"), nil},
    {"stopped after one path", f.owned + "\x00", errors.New("exit status 128"), []string{f.owned}},
    {"not installed", "", exec.ErrNotFound, nil},
  } {
    asked := []gitQuestion{}
    ignored := GitIgnoredPaths(f.at("app"), []string{f.owned, f.submodule, f.linked, f.loose}, func(arguments []string, input string) ([]byte, error) {
      if len(arguments) != 5 || arguments[0] != "-C" || !slices.Equal(arguments[2:], []string{"check-ignore", "--stdin", "-z"}) {
        t.Fatalf("Git was asked %q", arguments)
      }
      asked = append(asked, gitQuestion{arguments[1], input})
      if input == f.owned+"\x00" {
        return []byte(answer.out), answer.err
      }
      return []byte(input), nil
    })
    sortGitQuestions(asked)
    want := []gitQuestion{
      {f.at("app"), f.owned + "\x00"},
      {f.at("app", "vendor", "lib"), f.submodule + "\x00"},
      {f.at("side"), f.linked + "\x00"},
    }
    if outer == "" && !slices.Equal(asked, want) {
      t.Errorf("%s: asked %q, want %q", answer.name, asked, want)
    }
    for _, file := range []string{f.owned, f.submodule, f.linked} {
      if ignored[file] != (file != f.owned || slices.Contains(answer.ignored, f.owned)) {
        t.Errorf("%s: %s ignored=%v", answer.name, file, ignored[file])
      }
    }
  }
}
