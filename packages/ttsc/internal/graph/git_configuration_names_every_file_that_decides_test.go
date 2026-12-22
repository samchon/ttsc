package graph

import (
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestGitConfigurationNamesEveryFileThatDecides verifies which configuration
// files and user-wide ignore files decide what a worktree ignores.
//
// A resident session that observed only the repository's own files kept its
// flags after the user's ignore file changed (samchon/ttsc#2409).
//
//  1. Answer for Git with the entries of authored configuration files: none, an
//     ignore file named twice, one turned off, one only Git can expand, includes
//     and a failed command.
//  2. Move the user's files with each variable Git reads.
//  3. List the files of a linked worktree, whose .git names its repository
//     (samchon/ttsc#2500).
//  4. Ask where the installation keeps the system's configuration.
//
// @evidence contracts/testing.md#behavioral-verification The production functions build each question and read the answer in Git's -z format.
// @evidence contracts/testing.md#independent-expectations Every expected path is written out from the documentation of git-config and gitignore.
// @evidence contracts/testing.md#distinguishing-cases A later entry overrides an earlier one, an empty one differs from an absent one, and a relative include resolves against its own file while a relative ignore file resolves against the worktree.
// @evidence contracts/testing.md#execution-ownership Answers and variables are supplied, so no Git starts and no user file is read. The two files of the linked worktree lie in the test's own temporary directory.
func TestGitConfigurationNamesEveryFileThatDecides(t *testing.T) {
  base := t.TempDir()
  at := func(parts ...string) string { return filepath.Join(append([]string{base}, parts...)...) }
  top, system := at("app"), at("etc", "gitconfig")
  entry := func(origin, key, value string) string {
    return "file:" + filepath.ToSlash(origin) + "\x00" + key + "\n" + value + "\x00"
  }
  own := []string{system, at("app", ".git", "config"), at("app", ".git", "config.worktree")}
  user := []string{at("me", ".config", "git", "config"), at("me", ".gitconfig")}
  home := map[string]string{"HOME": at("me")}

  for _, scene := range []struct {
    name      string
    variables map[string]string
    listed    string
    failed    bool
    files     []string
    excludes  []string
  }{
    {name: "nothing configured", variables: home, files: user, excludes: []string{at("me", ".config", "git", "ignore")}},
    {name: "failed command", variables: home, failed: true, files: user, excludes: []string{at("me", ".config", "git", "ignore")}},
    {
      name: "named twice", variables: home, files: user, excludes: []string{at("me", "second")},
      listed: entry(system, "core.excludesfile", "/first") + entry(at("me", ".gitconfig"), "core.excludesfile", "~/second"),
    },
    {
      name: "relative to the worktree", variables: home, files: user, excludes: []string{at("app", "shared", "ignore")},
      listed: entry(".git/config", "core.excludesfile", "shared/ignore"),
    },
    {name: "turned off", variables: home, files: user, listed: entry(".git/config", "core.excludesfile", "")},
    {
      name: "another user's home", variables: home, files: user, excludes: []string{at("other", "ignore")},
      listed: entry(".git/config", "core.excludesfile", "~other/ignore"),
    },
    {
      name: "command line", variables: home, files: user, excludes: []string{at("line")},
      listed: "command line:\x00core.excludesfile\n" + filepath.ToSlash(at("line")) + "\x00",
    },
    {
      name: "includes", variables: home, excludes: []string{at("me", ".config", "git", "ignore")},
      files: append([]string{
        at("me", "work"), at("me", "side"), at("app", ".git", "extra"), at("app", ".git", "HEAD"), at("nested", "file"),
      }, user...),
      listed: entry(at("me", ".gitconfig"), "include.path", "work") +
        entry(at("me", ".gitconfig"), "includeif.gitdir:~/app/.path", "~/side") +
        entry(".git/config", "includeif.onbranch:main.path", "extra") +
        entry(at("nested", "file"), "user.name", "path"),
    },
    {
      name: "moved user directory", variables: map[string]string{"HOME": at("me"), "XDG_CONFIG_HOME": at("xdg")},
      files: []string{at("me", ".gitconfig"), at("xdg", "git", "config")}, excludes: []string{at("xdg", "git", "ignore")},
    },
    {
      name: "moved user file", variables: map[string]string{"HOME": at("me"), "GIT_CONFIG_GLOBAL": at("global")},
      files: []string{at("global")}, excludes: []string{at("me", ".config", "git", "ignore")},
    },
    {
      name: "Windows without HOME",
      variables: map[string]string{
        "HOMEDRIVE": base, "HOMEPATH": string(filepath.Separator) + "me", "USERPROFILE": at("profile"),
      },
      files:    append([]string{at("profile", ".config", "git", "config"), at("profile", ".gitconfig")}, user...),
      excludes: []string{at("me", ".config", "git", "ignore"), at("profile", ".config", "git", "ignore")},
    },
    {name: "no home"},
  } {
    lists := 0
    configuration := ReadGitConfiguration(top, []string{system}, func(arguments []string, _ string) ([]byte, error) {
      switch strings.Join(arguments, " ") {
      case "-C " + top + " config --list --show-origin -z":
        lists++
        if scene.failed {
          return nil, errors.New("exit status 128")
        }
        return []byte(scene.listed), nil
      case "-C " + top + " config --path --get core.excludesFile":
        return []byte(filepath.ToSlash(at("other", "ignore")) + "\n"), nil
      }
      t.Fatalf("%s: Git was asked %q", scene.name, arguments)
      return nil, nil
    }, func(name string) string { return scene.variables[name] })
    want := slices.Concat(own, scene.files)
    slices.Sort(want)
    if !slices.Equal(configuration.Files, want) {
      t.Errorf("%s: files=%v want=%v", scene.name, configuration.Files, want)
    }
    if !slices.Equal(configuration.Excludes, scene.excludes) {
      t.Errorf("%s: excludes=%v want=%v", scene.name, configuration.Excludes, scene.excludes)
    }
    if lists != 1 {
      t.Errorf("%s: listed %d times", scene.name, lists)
    }
  }

  // The files that name another repository decide which configuration counts.
  private := at("app", ".git", "worktrees", "side")
  for file, content := range map[string]string{
    at("side", ".git"):                  "gitdir: " + private + "\n",
    filepath.Join(private, "commondir"): "../..\n",
  } {
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  want := []string{
    system, at("app", ".git", "config"), at("side", ".git"),
    filepath.Join(private, "commondir"), filepath.Join(private, "config.worktree"),
  }
  slices.Sort(want)
  if files := GitConfigurationFiles(at("side"), []string{system}, func(string) string { return "" }); !slices.Equal(files, want) {
    t.Errorf("a linked worktree is configured by %v, want %v", files, want)
  }

  usual := filepath.FromSlash("/etc/gitconfig")
  for _, scene := range []struct {
    out  string
    err  error
    want string
  }{
    {filepath.ToSlash(system) + "\n", nil, system},
    {"", nil, usual},
    {"usage: git var", errors.New("exit status 129"), usual},
  } {
    if named := GitSystemConfiguration(func([]string, string) ([]byte, error) { return []byte(scene.out), scene.err }); !slices.Equal(named, []string{scene.want}) {
      t.Errorf("%q names %v, want %s", scene.out, named, scene.want)
    }
  }
}
