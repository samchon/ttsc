package graph

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// ignoreFixture is a repository with a submodule inside it, a linked worktree
// beside it and a directory no repository holds, each with one source.
type ignoreFixture struct {
  t    *testing.T
  base string
  // owned lies in the repository, linked in the worktree and loose in none.
  owned, submodule, linked, loose string
}

func newIgnoreFixture(t *testing.T) *ignoreFixture {
  t.Helper()
  // macOS links its temporary directory and Windows can shorten its name.
  base, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  f := &ignoreFixture{t: t, base: base}
  f.write("ref: refs/heads/main\n", "app", ".git", "HEAD")
  f.write("gitdir: ../../.git/modules/lib\n", "app", "vendor", "lib", ".git")
  f.write("ref: refs/heads/main\n", "app", ".git", "modules", "lib", "HEAD")
  f.write("gitdir: "+f.at("app", ".git", "worktrees", "side")+"\n", "side", ".git")
  f.write("../..\n", "app", ".git", "worktrees", "side", "commondir")
  f.owned = f.write("", "app", "src", "a.ts")
  f.submodule = f.write("", "app", "vendor", "lib", "index.ts")
  f.linked = f.write("", "side", "index.ts")
  f.loose = f.write("", "loose", "index.ts")
  return f
}

// at names a path below the fixture.
func (f *ignoreFixture) at(parts ...string) string {
  return filepath.Join(append([]string{f.base}, parts...)...)
}

// write creates one file and returns its path.
func (f *ignoreFixture) write(content string, parts ...string) string {
  f.t.Helper()
  file := f.at(parts...)
  if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
    f.t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
    f.t.Fatal(err)
  }
  return file
}

// linkDirectory makes alias lead to target, by a junction on Windows, which
// needs no right of the account (samchon/ttsc#2719).
func (f *ignoreFixture) linkDirectory(target, alias string) {
  f.t.Helper()
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := create(target, alias); err != nil {
    f.t.Fatal(err)
  }
}

// gitQuestion is what one repository was asked about.
type gitQuestion struct {
  top   string
  files string
}

func sortGitQuestions(asked []gitQuestion) {
  slices.SortFunc(asked, func(a, b gitQuestion) int { return strings.Compare(a.top, b.top) })
}
