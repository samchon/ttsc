package graph

import (
  "os"
  "reflect"
  "runtime"
  "slices"
  "testing"
)

// TestGitIgnoreAsksAboutALinkedSourceAtItsPlace verifies a source behind a
// linked directory is asked about where it lies and marked under the name the
// graph has for it (samchon/ttsc#2500).
//
// Git ends its command at a path beyond a link, which left every later source
// without an answer.
//
//  1. Ask about a source through a linked directory, beside the same source by its
//     own name and one that is a link itself, and require one question without
//     the linked name.
//  2. List what decides the answer, and require the linked directory among it,
//     since its link can move.
//
// @evidence contracts/testing.md#behavioral-verification The production question and input functions run over real links.
// @evidence contracts/testing.md#independent-expectations Each source's place follows from the link the test makes, and Git judges a file that is a link by its own name.
// @evidence contracts/testing.md#distinguishing-cases A link before the file contrasts with the file as a link and with a source of another repository.
// @evidence contracts/testing.md#execution-ownership In-process calls over the test's owned temporary directory; no process starts. The linked directory is a junction on Windows; an account there without the right to a file symlink loses only the source that is a link itself.
func TestGitIgnoreAsksAboutALinkedSourceAtItsPlace(t *testing.T) {
  f := newIgnoreFixture(t)
  f.linkDirectory(f.at("app", "src"), f.at("alias"))
  aliased := f.at("alias", "a.ts")
  // An account of Windows may be refused a file link. The name is then a
  // missing file, which is asked about the same way.
  itself := f.at("app", "src", "link.ts")
  if err := os.Symlink(f.loose, itself); err != nil && runtime.GOOS != "windows" {
    t.Fatal(err)
  }

  asked := []gitQuestion{}
  ignored := GitIgnoredPaths("", []string{aliased, itself, f.owned, f.linked}, func(arguments []string, input string) ([]byte, error) {
    asked = append(asked, gitQuestion{arguments[1], input})
    return []byte(input), nil
  })
  sortGitQuestions(asked)
  if want := []gitQuestion{
    {f.at("app"), f.owned + "\x00" + itself + "\x00"},
    {f.at("side"), f.linked + "\x00"},
  }; !slices.Equal(asked, want) {
    t.Errorf("asked %q, want %q", asked, want)
  }
  if want := map[string]bool{aliased: true, itself: true, f.owned: true, f.linked: true}; !reflect.DeepEqual(ignored, want) {
    t.Errorf("ignored=%v want=%v", ignored, want)
  }

  direct, _ := GitIgnoreInputs([]string{f.owned})
  want := append(slices.Clone(direct), f.at("alias"))
  slices.Sort(want)
  if inputs, worktrees := GitIgnoreInputs([]string{aliased}); !slices.Equal(inputs, want) || !slices.Equal(worktrees, []string{f.at("app")}) {
    t.Errorf("%s is decided by %v in %v, want %v", aliased, inputs, worktrees, want)
  }
}
