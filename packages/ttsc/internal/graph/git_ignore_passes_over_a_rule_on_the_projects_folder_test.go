package graph

import (
  "reflect"
  "slices"
  "strings"
  "testing"
)

// TestGitIgnorePassesOverARuleOnTheProjectsFolder verifies a rule on the
// project's own folder marks nothing below it, while every other source keeps
// the answer Git gives (samchon/ttsc#2769).
//
// Git reports each file below an ignored folder as ignored. A project kept in
// such a folder would then have no source left that is not marked.
//
//  1. Ask for a project whose folder Git ignores, and for one it does not, beside a
//     sibling folder of a longer name and two other repositories.
//  2. Open the ignored project through a link: the place the link leads to is
//     asked about, and nothing is marked.
//
// @evidence contracts/testing.md#behavioral-verification The production question function runs over real directories, and the test answers for Git.
// @evidence contracts/testing.md#independent-expectations Each answer names the ignored paths by hand, and the marks follow from which of them is the project's folder.
// @evidence contracts/testing.md#distinguishing-cases An ignored project folder contrasts with ignored files alone, with a sibling folder of a longer name, with the root of a worktree and with a linked project.
// @evidence contracts/testing.md#execution-ownership In-process calls over the test's owned temporary directory; no process starts. The link is a junction on Windows.
func TestGitIgnorePassesOverARuleOnTheProjectsFolder(t *testing.T) {
  f := newIgnoreFixture(t)
  beside := f.at("app", "srcs", "b.ts")
  for _, whole := range []bool{true, false} {
    asked := []gitQuestion{}
    ignored := GitIgnoredPaths(f.at("app", "src"), []string{f.owned, beside, f.submodule, f.linked}, func(arguments []string, input string) ([]byte, error) {
      asked = append(asked, gitQuestion{arguments[1], input})
      if !whole {
        input = strings.TrimSuffix(input, f.at("app", "src")+"\x00")
      }
      return []byte(input), nil
    })
    sortGitQuestions(asked)
    if want := []gitQuestion{
      {f.at("app"), f.owned + "\x00" + beside + "\x00" + f.at("app", "src") + "\x00"},
      {f.at("app", "vendor", "lib"), f.submodule + "\x00"},
      {f.at("side"), f.linked + "\x00"},
    }; !slices.Equal(asked, want) {
      t.Errorf("asked %q, want %q", asked, want)
    }
    want := map[string]bool{beside: true, f.submodule: true, f.linked: true}
    if !whole {
      want[f.owned] = true
    }
    if !reflect.DeepEqual(ignored, want) {
      t.Errorf("with the project's folder ignored=%v: ignored=%v want=%v", whole, ignored, want)
    }
  }

  f.linkDirectory(f.at("app", "src"), f.at("alias"))
  if ignored := GitIgnoredPaths(f.at("alias"), []string{f.at("alias", "a.ts")}, func(_ []string, input string) ([]byte, error) {
    if want := f.owned + "\x00" + f.at("app", "src") + "\x00"; input != want {
      t.Errorf("asked %q, want %q", input, want)
    }
    return []byte(input), nil
  }); ignored != nil {
    t.Errorf("a linked project's own folder marked %v", ignored)
  }
}
