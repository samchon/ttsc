package graph

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestGitIgnoreReadsARepositoryWithoutAProject verifies files are asked about
// without a project folder, and a .git file that names no directory leaves the
// repository's own places as its inputs.
//
//  1. Ask about a file of a repository for no project, where Git ignores its
//     folder too.
//  2. Write .git files with another text and with an empty name, and require the
//     index below .git itself.
//
// @evidence contracts/testing.md#behavioral-verification GitIgnoredPaths and GitIgnoreInputs run over a real folder with a Git command of the test.
// @evidence contracts/testing.md#independent-expectations An empty project asks about no folder, by its documentation. Git reads "gitdir: <path>" only.
// @evidence contracts/testing.md#distinguishing-cases With the folder as the project the same answer selects nothing.
// @evidence contracts/testing.md#execution-ownership The command is a function of the test, so no process starts. The files are in its temporary directory.
func TestGitIgnoreReadsARepositoryWithoutAProject(t *testing.T) {
  f := newIgnoreFixture(t)
  folder := filepath.Dir(f.owned)
  ignoresAll := func([]string, string) ([]byte, error) { return []byte(folder + "\x00" + f.owned + "\x00"), nil }
  if ignored := GitIgnoredPaths("", []string{f.owned}, ignoresAll); !ignored[f.owned] || len(ignored) != 1 {
    t.Errorf("without a project %v is ignored, want the file", ignored)
  }
  if ignored := GitIgnoredPaths(folder, []string{f.owned}, ignoresAll); ignored != nil {
    t.Errorf("inside an ignored project %v is ignored, want nothing", ignored)
  }
  for name, content := range map[string]string{"other": "nothing about a directory\n", "empty": "gitdir:\n"} {
    f.write(content, name, ".git")
    paths, _ := GitIgnoreInputs([]string{f.write("", name, "a.ts")})
    if index := f.at(name, ".git", "index"); !slices.Contains(paths, index) {
      t.Errorf("%s: the inputs %v lack %s", name, paths, index)
    }
  }
}
