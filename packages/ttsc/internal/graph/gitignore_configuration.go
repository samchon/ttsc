package graph

import (
  "maps"
  "path/filepath"
  "slices"
  "strings"
)

// GitConfiguration is what Git's configuration adds to the files that decide
// which sources a worktree ignores. The paths need not exist.
//
// @evidence contracts/common.md#principled-implementation Configuration and ignore files are kept apart, because a change of the first can name other ignore files while a change of the second cannot.
// @evidence contracts/common.md#clear-and-simple-design The type holds two lists of paths; ReadGitConfiguration fills them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that does not exist is listed too, so its creation is not missed.
// @evidence contracts/common.md#meaningful-documentation The comments name what each list holds and that a path may be absent.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type only carries paths; the functions that fill it choose their form.
// @evidenceExclude contracts/performance.md#efficient-algorithms A data type chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A data type shares no computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A data type owns no resource; its holder decides how long the lists live.
type GitConfiguration struct {
  // Files hold configuration, or would once they are created.
  Files []string

  // Excludes are the user-wide ignore files.
  Excludes []string
}

// GitSystemConfiguration lists where the installed Git keeps the configuration
// of the whole system. A Git that cannot say has the usual path.
//
// @evidence contracts/common.md#principled-implementation Git names the path of its own installation, which differs between distributions.
// @evidence contracts/common.md#clear-and-simple-design One question and its fallback.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The fallback is Git's documented default, and a path that does not exist only adds a missing input.
// @evidence contracts/common.md#meaningful-documentation The comment states when the fallback applies.
// @evidence contracts/portability.md#os-neutral-implementation Git's slashes become the system's own.
// @evidence contracts/performance.md#efficient-algorithms One command.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer belongs to the installation; the caller keeps it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the returned list.
func GitSystemConfiguration(git GitCommand) []string {
  out, err := git([]string{"var", "GIT_CONFIG_SYSTEM"}, "")
  if name := strings.TrimSpace(string(out)); err == nil && name != "" {
    return []string{filepath.Clean(filepath.FromSlash(name))}
  }
  return []string{filepath.FromSlash("/etc/gitconfig")}
}

// GitConfigurationFiles lists, in ascending order, the configuration files of
// a worktree that are known without asking Git: the system's, the user's and
// the repository's own, with the two files that name the repository of a
// submodule or a linked worktree.
//
// @evidence contracts/common.md#principled-implementation The list follows git-config's documented files and the variables that move them.
// @evidence contracts/common.md#clear-and-simple-design The included files need Git's answer and belong to ReadGitConfiguration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every place Git can take the user's file from is listed, not only one that exists now.
// @evidence contracts/common.md#meaningful-documentation The comment names the three owners.
// @evidence contracts/portability.md#os-neutral-implementation The environment is a parameter, and a Windows home without HOME is resolved as Git for Windows does.
// @evidence contracts/performance.md#efficient-algorithms At most two small files of a linked worktree are read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the list with the configuration it belongs to.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the returned list.
func GitConfigurationFiles(top string, system []string, environment func(string) string) []string {
  common, private := gitDirectories(top)
  files := map[string]bool{
    filepath.Join(common, "config"):           true,
    filepath.Join(private, "config.worktree"): true,
  }
  // Naming another repository moves the configuration, index and excludes at
  // once, while the files of the former one can stand unchanged.
  if entry := filepath.Join(top, ".git"); private != entry {
    files[entry] = true
    files[filepath.Join(private, "commondir")] = true
  }
  for _, file := range system {
    files[file] = true
  }
  if named := environment("GIT_CONFIG_GLOBAL"); named != "" {
    files[gitPathname(named, top, nil)[0]] = true
  } else {
    for _, directory := range gitUserDirectories(environment) {
      files[filepath.Join(directory, "config")] = true
    }
    for _, home := range gitHomes(environment) {
      files[filepath.Join(home, ".gitconfig")] = true
    }
  }
  return slices.Sorted(maps.Keys(files))
}

// ReadGitConfiguration asks Git which configuration a worktree has and which
// user-wide ignore files follow from it. A failed question leaves the files
// and the default that are known without Git.
//
// @evidence contracts/common.md#principled-implementation Git lists every entry with the file it came from, so includes and conditions are Git's own; core.excludesFile and its default follow gitignore's documentation.
// @evidence contracts/common.md#clear-and-simple-design One pass over the entries collects the files, the last excludes entry and the includes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An include whose file does not exist is listed too, since its creation changes the answer.
// @evidence contracts/common.md#meaningful-documentation The comment states what a failed question leaves.
// @evidence contracts/portability.md#os-neutral-implementation The -z protocol carries paths without quoting, and relative ones resolve against the file or worktree Git resolves them against.
// @evidence contracts/performance.md#efficient-algorithms One command per call; a second one expands a path only Git can expand.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the result while its files stand.
// @evidence contracts/performance.md#bound-retention-and-release-resources The command owns its process until it returns.
func ReadGitConfiguration(top string, system []string, git GitCommand, environment func(string) string) GitConfiguration {
  files := map[string]bool{}
  for _, file := range GitConfigurationFiles(top, system, environment) {
    files[file] = true
  }
  homes := gitHomes(environment)
  excludes, configured := "", false
  out, _ := git([]string{"-C", top, "config", "--list", "--show-origin", "-z"}, "")
  fields := strings.Split(string(out), "\x00")
  for index := 0; index+1 < len(fields); index += 2 {
    base := top
    if origin, ok := strings.CutPrefix(fields[index], "file:"); ok {
      file := gitPathname(origin, top, nil)[0]
      files[file] = true
      base = filepath.Dir(file)
    }
    key, value, _ := strings.Cut(fields[index+1], "\n")
    condition, conditional := strings.CutPrefix(key, "includeif.")
    switch {
    case key == "core.excludesfile":
      excludes, configured = value, true
    case key == "include.path", conditional && strings.HasSuffix(key, ".path"):
      for _, file := range gitPathname(value, base, homes) {
        files[file] = true
      }
      if strings.HasPrefix(condition, "onbranch:") {
        _, private := gitDirectories(top)
        files[filepath.Join(private, "HEAD")] = true
      }
    }
  }

  result := GitConfiguration{Files: slices.Sorted(maps.Keys(files))}
  switch {
  case !configured:
    for _, directory := range gitUserDirectories(environment) {
      result.Excludes = append(result.Excludes, filepath.Join(directory, "ignore"))
    }
  case excludes == "":
    // An empty name turns the user-wide file off.
  case strings.HasPrefix(excludes, "%(prefix)") || strings.HasPrefix(excludes, "~") && !strings.HasPrefix(excludes, "~/"):
    // Another user's home and the installation's prefix are Git's to resolve.
    expanded, err := git([]string{"-C", top, "config", "--path", "--get", "core.excludesFile"}, "")
    if name := strings.TrimRight(string(expanded), "\r\n"); err == nil && name != "" {
      result.Excludes = gitPathname(name, top, nil)
    }
  default:
    result.Excludes = gitPathname(excludes, top, homes)
  }
  return result
}

// gitPathname resolves a path of Git's configuration against base. One in the
// user's home has a spelling per home Git may take.
func gitPathname(name, base string, homes []string) []string {
  name = strings.TrimPrefix(name, ":(optional)")
  if rest, ok := strings.CutPrefix(name, "~/"); ok && len(homes) > 0 {
    paths := make([]string, len(homes))
    for index, home := range homes {
      paths[index] = filepath.Join(home, filepath.FromSlash(rest))
    }
    return paths
  }
  name = filepath.FromSlash(name)
  if !filepath.IsAbs(name) {
    name = filepath.Join(base, name)
  }
  return []string{filepath.Clean(name)}
}

// gitHomes lists the user's home as Git takes it. Git for Windows sets a
// missing HOME from one of two other variables, whichever exists.
func gitHomes(environment func(string) string) []string {
  if home := environment("HOME"); home != "" {
    return []string{filepath.Clean(home)}
  }
  homes := []string{}
  if drive, path := environment("HOMEDRIVE"), environment("HOMEPATH"); drive != "" && path != "" {
    homes = append(homes, filepath.Clean(drive+path))
  }
  if profile := environment("USERPROFILE"); profile != "" && !slices.Contains(homes, filepath.Clean(profile)) {
    homes = append(homes, filepath.Clean(profile))
  }
  return homes
}

// gitUserDirectories lists the user's directory of Git files.
func gitUserDirectories(environment func(string) string) []string {
  if directory := environment("XDG_CONFIG_HOME"); directory != "" {
    return []string{filepath.Join(directory, "git")}
  }
  directories := []string{}
  for _, home := range gitHomes(environment) {
    directories = append(directories, filepath.Join(home, ".config", "git"))
  }
  return directories
}
