package graph

import (
  "errors"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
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
//     Group the sources of a graph over all four.
//     List the files that decide the answer for each.
//  2. Ask about one source per repository while Git answers, finds nothing, stops
//     midway or is not installed for one of them. The project is the root of the
//     first, so no submodule may be asked about it (samchon/ttsc#2820).
//     Ask for a project whose own folder Git ignores, and for one it does not
//     (samchon/ttsc#2769).
//  3. Write a question and read answers.
//     Prepare the process of a question asked from inside a Git hook.
//  4. Reach a source through a linked directory as well, beside a source that is a
//     link itself (samchon/ttsc#2500). The directory's link is a junction on
//     Windows (samchon/ttsc#2719).
//
// @evidence contracts/testing.md#behavioral-verification The production source list, grouping, input list, query and answer functions run over real directories and authored Git files.
// @evidence contracts/testing.md#independent-expectations The fixture's .git entries decide each owner, and Git's documented layout (gitdir and commondir files, info/exclude, index, a .gitignore per directory) and -z protocol are written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A plain repository, a submodule, a linked worktree and an unowned directory contrast; one file declares two nodes, one node has no file and one is a bundled library. Each way a Git command ends is told apart, beside repositories that answered. An ignored project folder contrasts with ignored files alone, with a sibling folder of a longer name and with the root of a worktree. Variables that select a repository contrast with a longer name, another letter case and the user's configuration; a link before the file contrasts with the file as a link.
// @evidence contracts/testing.md#execution-ownership In-process calls over the test's owned temporary directory; the prepared process is never started. The linked directory is a junction on Windows; an account there without the right to a file symlink loses only the source that is a link itself.
func TestGitIgnoreAsksEachRepositoryAboutItsOwnSources(t *testing.T) {
  // macOS links its temporary directory and Windows can shorten its name.
  base, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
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
  groups, _ := newGitRepositories().group(sources)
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
    ignored := GitIgnoredPaths(at("app"), []string{owned, submodule, linked, loose}, func(arguments []string, input string) ([]byte, error) {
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

  // A rule on the project's own folder marks nothing below it. A source beside
  // the folder and those of other repositories keep their answers.
  beside := at("app", "srcs", "b.ts")
  for _, whole := range []bool{true, false} {
    asked := []question{}
    ignored := GitIgnoredPaths(at("app", "src"), []string{owned, beside, submodule, linked}, func(arguments []string, input string) ([]byte, error) {
      asked = append(asked, question{arguments[1], input})
      if !whole {
        input = strings.TrimSuffix(input, at("app", "src")+"\x00")
      }
      return []byte(input), nil
    })
    slices.SortFunc(asked, func(a, b question) int { return strings.Compare(a.top, b.top) })
    if want := []question{
      {at("app"), owned + "\x00" + beside + "\x00" + at("app", "src") + "\x00"},
      {at("app", "vendor", "lib"), submodule + "\x00"},
      {at("side"), linked + "\x00"},
    }; !slices.Equal(asked, want) {
      t.Errorf("asked %q, want %q", asked, want)
    }
    want := map[string]bool{beside: true, submodule: true, linked: true}
    if !whole {
      want[owned] = true
    }
    if !reflect.DeepEqual(ignored, want) {
      t.Errorf("with the project's folder ignored=%v: ignored=%v want=%v", whole, ignored, want)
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

  // A hook's variables would answer for the hook's repository whatever -C says.
  kept := []string{"PATH=/bin", "GIT_CONFIG_GLOBAL=/me/config", "GIT_DIRECTORY=kept"}
  hook := gitProcess([]string{"-C", base, "check-ignore"}, "asked", append(slices.Clone(kept),
    "GIT_DIR=.git", "Git_Work_Tree=/work", "GIT_INDEX_FILE=.git/index", "GIT_COMMON_DIR=.git", "GIT_PREFIX=src/"))
  if !slices.Equal(hook.Env, kept) {
    t.Errorf("the process inherits %q, want %q", hook.Env, kept)
  }
  if input, err := io.ReadAll(hook.Stdin); err != nil || string(input) != "asked" || !slices.Equal(hook.Args, []string{"git", "-C", base, "check-ignore"}) {
    t.Errorf("the process runs %q with %q: %v", hook.Args, input, err)
  }

  t.Run("links", func(t *testing.T) {
    linkDirectory := os.Symlink
    if runtime.GOOS == "windows" {
      linkDirectory = func(target, link string) error { return windowsjunction.Create(link, target) }
    }
    if err := linkDirectory(at("app", "src"), at("alias")); err != nil {
      t.Fatal(err)
    }
    // An account of Windows may be refused a file link. The name is then a
    // missing file, which is asked about the same way.
    itself := at("app", "src", "link.ts")
    if err := os.Symlink(loose, itself); err != nil && runtime.GOOS != "windows" {
      t.Fatal(err)
    }
    aliased := at("alias", "a.ts")

    // Git stops at a path beyond a link, so it must never be given one.
    asked := []question{}
    ignored := GitIgnoredPaths("", []string{aliased, itself, owned, linked}, func(arguments []string, input string) ([]byte, error) {
      asked = append(asked, question{arguments[1], input})
      return []byte(input), nil
    })
    slices.SortFunc(asked, func(a, b question) int { return strings.Compare(a.top, b.top) })
    if want := []question{
      {at("app"), owned + "\x00" + itself + "\x00"},
      {at("side"), linked + "\x00"},
    }; !slices.Equal(asked, want) {
      t.Errorf("asked %q, want %q", asked, want)
    }
    if want := map[string]bool{aliased: true, itself: true, owned: true, linked: true}; !reflect.DeepEqual(ignored, want) {
      t.Errorf("ignored=%v want=%v", ignored, want)
    }

    // A project opened through the link has the place the link leads to.
    if ignored := GitIgnoredPaths(at("alias"), []string{aliased}, func(_ []string, input string) ([]byte, error) {
      if want := owned + "\x00" + at("app", "src") + "\x00"; input != want {
        t.Errorf("asked %q, want %q", input, want)
      }
      return []byte(input), nil
    }); ignored != nil {
      t.Errorf("a linked project's own folder marked %v", ignored)
    }

    // The linked directory is observed, since its link can move.
    direct, _ := GitIgnoreInputs([]string{owned})
    want := append(slices.Clone(direct), at("alias"))
    slices.Sort(want)
    if inputs, worktrees := GitIgnoreInputs([]string{aliased}); !slices.Equal(inputs, want) || !slices.Equal(worktrees, []string{at("app")}) {
      t.Errorf("%s is decided by %v in %v, want %v", aliased, inputs, worktrees, want)
    }
  })
}
