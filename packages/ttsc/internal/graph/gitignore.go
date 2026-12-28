package graph

import (
  "maps"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/internal/e2etrace"
)

// GitCommand runs git with the arguments, writes input to its standard input
// and returns its standard output. A nonzero exit or a failed start is the
// error, beside whatever was printed before it.
//
// @evidence contracts/common.md#principled-implementation Output and error are both returned, because check-ignore ends with an error when it has nothing to print.
// @evidence contracts/common.md#clear-and-simple-design One call is one Git command, whatever it asks.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Text printed before a failure is kept instead of being dropped with it.
// @evidence contracts/common.md#meaningful-documentation The comment states the input, the result and what counts as an error.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type starts no process; RunGit does.
// @evidenceExclude contracts/performance.md#efficient-algorithms A function type chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A function type shares no computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A function type owns no process.
type GitCommand func(arguments []string, input string) ([]byte, error)

// RunGit is the GitCommand of the git executable on PATH.
//
// @evidence contracts/common.md#principled-implementation childprocess.Output returns the printed bytes with the exit status or start failure as its error, which is what GitCommand asks for, and does not wait for a daemon that Git leaves behind.
// @evidence contracts/common.md#clear-and-simple-design It only runs the command; the question and the reading of the answer belong to GitIgnoredPaths.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failure is returned, not turned into an empty answer here.
// @evidence contracts/common.md#meaningful-documentation The comment names the executable that is run.
// @evidence contracts/portability.md#os-neutral-implementation Executable and arguments go to os/exec separately, without a shell.
// @evidence contracts/performance.md#efficient-algorithms One child process per call.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides when an answer can be kept.
// @evidence contracts/performance.md#bound-retention-and-release-resources childprocess.Output owns the child, its pipes and its copy goroutines until it returns, a second after the end of the child at the latest.
func RunGit(arguments []string, input string) ([]byte, error) {
  return runGitProcess(gitProcess(arguments, input, os.Environ()))
}

// runGitProcess runs a prepared Git command. A hook or a daemon that outlives
// Git and holds its output open is not waited for (samchon/ttsc#3834).
func runGitProcess(cmd *exec.Cmd) ([]byte, error) {
  observation := e2etrace.BeginCommand(cmd, "Output")
  out, err := childprocess.Output(cmd)
  observation.Result(err)
  return out, err
}

// gitProcess prepares the process of one Git command. It leaves out the
// variables that select a repository: Git sets them for its hooks, and they
// take precedence over the worktree a question names with -C
// (samchon/ttsc#2500).
func gitProcess(arguments []string, input string, environment []string) *exec.Cmd {
  cmd := exec.Command("git", arguments...)
  cmd.Stdin = strings.NewReader(input)
  cmd.Env = slices.DeleteFunc(slices.Clone(environment), func(variable string) bool {
    name, _, _ := strings.Cut(variable, "=")
    switch strings.ToUpper(name) {
    case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX":
      return true
    }
    return false
  })
  return cmd
}

// GitIgnoredFiles returns the graph's source files that git ignores: generated
// output an author does not navigate, such as a Prisma client or other codegen
// emitted as real .ts into the source tree. Graph declaration classification
// treats declaration files separately; driver.SourceFiles itself still exposes
// loaded declaration files. Dump projection marks reported matches as Ignored
// rather than dropping the nodes here; consumer presentation owns de-surfacing.
//
// @evidence contracts/common.md#principled-implementation The graph's own physical files are the whole question, and GitIgnoredPaths answers it by each file's repository.
// @evidence contracts/common.md#clear-and-simple-design The one-shot commands ask with a graph; a resident session, which keeps the files, asks GitIgnoredPaths directly.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Membership comes from Git rather than from a generated-code name heuristic.
// @evidence contracts/common.md#meaningful-documentation The comment states what an ignored source means and who hides it.
// @evidence contracts/portability.md#os-neutral-implementation Node files keep the compiler's own spelling in the question and the answer.
// @evidence contracts/performance.md#efficient-algorithms One scan of the nodes collects each file once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A one-shot dump asks once; the resident session owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The file list is local to the call.
func GitIgnoredFiles(project string, g *Graph, git GitCommand) map[string]bool {
  return GitIgnoredPaths(project, PhysicalSources(g), git)
}

// PhysicalSources lists each file of the disk that declares a node of the
// graph once, in ascending order. The compiler's bundled libraries have no
// file.
//
// @evidence contracts/common.md#principled-implementation The node's own file field decides, and only an absent file and the compiler's bundled scheme are left out.
// @evidence contracts/common.md#clear-and-simple-design One set is collected and sorted.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No path is dropped for its name or extension.
// @evidence contracts/common.md#meaningful-documentation The comment states the order and the exclusion.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are compared as the compiler spells them and are not interpreted.
// @evidence contracts/performance.md#efficient-algorithms One pass over the nodes and one sort of the distinct files.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each graph is a new input; callers keep the list they need.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the returned list.
func PhysicalSources(g *Graph) []string {
  files := map[string]bool{}
  for _, node := range g.Nodes {
    if node.File != "" && !strings.HasPrefix(node.File, "bundled:///") {
      files[node.File] = true
    }
  }
  return slices.Sorted(maps.Keys(files))
}

// GitIgnoredPaths returns the files that git ignores, or nil when it ignores
// none, git is unavailable or no repository holds a file. A tracked file is
// never ignored.
//
// Every repository is asked about its own files only. Git ends check-ignore
// with a fatal error at the first path outside the repository or inside one of
// its submodules, and the paths after it would stay unanswered
// (samchon/ttsc#2353). A path that crosses a symbolic link ends it too, so a
// file is asked about at its physical place, where Git tracks it
// (samchon/ttsc#2500).
//
// A repository around the project can ignore the project's folder. That tells
// where the project was put, not which of its files are generated, so nothing
// below the folder is returned then (samchon/ttsc#2769). Git does not look at
// rules inside an ignored folder, so those select nothing either. An empty
// project asks about no folder.
//
// @evidence contracts/common.md#principled-implementation Git check-ignore decides membership by the ignore rules and index of the repository that holds each file, over its NUL-delimited protocol, and answers for the project's folder in the same way. A failed query contributes no ignored path, because this optional result has no error lane.
// @evidence contracts/common.md#clear-and-simple-design The files are grouped, asked and read by one function each, and the command that runs Git is the caller's.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is guessed for a file Git did not name.
// @evidence contracts/common.md#meaningful-documentation The comment states every empty result, why repositories are asked apart and what an ignored project folder means.
// @evidence contracts/portability.md#os-neutral-implementation Answers return to the compiler's own spelling whichever physical path was asked about, and the -z protocol carries filenames without quoting.
// @evidence contracts/performance.md#efficient-algorithms One command per repository evaluates all of its files, so a project inside one repository starts one process.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A caller that keeps the answer observes GitIgnoreInputs and ReadGitConfiguration to know when to ask again.
// @evidence contracts/performance.md#bound-retention-and-release-resources The command owns its process until it returns. The returned substrings can retain the complete output.
func GitIgnoredPaths(project string, files []string, git GitCommand) map[string]bool {
  ignored := map[string]bool{}
  repositories := newGitRepositories()
  groups, spellings := repositories.group(files)
  folder, holder := "", ""
  if project != "" {
    folder = filepath.Dir(repositories.locate(filepath.Join(project, "tsconfig.json")))
    holder = repositories.top(folder)
  }
  for top, owned := range groups {
    if top == "" {
      continue
    }
    // Only the repository that holds the folder can ignore it, and none can
    // ignore the root of its own worktree. The folder is outside a submodule
    // below it.
    asksFolder := top == holder && top != folder
    if asksFolder {
      owned = append(owned, folder)
    }
    // check-ignore exits 0 with the ignored paths on stdout, 1 with no output
    // when none match, and 128 when it cannot go on. Only stdout matters: read
    // whatever it holds.
    out, _ := git([]string{"-C", top, "check-ignore", "--stdin", "-z"}, gitIgnoreQuery(owned))
    answer := gitIgnoredAnswer(string(out))
    if asksFolder && slices.Contains(answer, folder) {
      below := strings.TrimSuffix(folder, string(filepath.Separator)) + string(filepath.Separator)
      answer = slices.DeleteFunc(answer, func(path string) bool { return strings.HasPrefix(filepath.Clean(path), below) })
    }
    for _, path := range answer {
      for _, file := range spellings[path] {
        ignored[file] = true
      }
    }
  }
  if len(ignored) == 0 {
    return nil
  }
  return ignored
}

// GitIgnoreInputs lists, in ascending order, the paths whose content decides
// GitIgnoredPaths for the files: each .gitignore from a file's directory up to
// its worktree root, the exclude file and index of its repository, and the
// places a .git could appear that would give the file another one. A file
// reached through a link adds the directory it is named in, which becomes
// another one when the link moves. The paths need not exist.
//
// The worktree roots are returned beside them. What Git's configuration adds
// for each is ReadGitConfiguration's.
//
// @evidence contracts/common.md#principled-implementation The list follows gitignore's documented sources of patterns, and the index, because Git never ignores a tracked file.
// @evidence contracts/common.md#clear-and-simple-design The same grouping that decides which repository is asked decides which files to observe.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The user-wide exclude file is left to the function that asks Git for it instead of being guessed here.
// @evidence contracts/common.md#meaningful-documentation The comment names each listed path and where the user-wide ones come from.
// @evidence contracts/portability.md#os-neutral-implementation Directories are walked with filepath, which ends at a drive or filesystem root on every system.
// @evidence contracts/performance.md#efficient-algorithms Each directory is visited once, however many files it holds.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the list with the answer it belongs to.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the returned list.
func GitIgnoreInputs(files []string) (paths, worktrees []string) {
  inputs := map[string]bool{}
  visited := map[string]bool{}
  groups, spellings := newGitRepositories().group(files)
  for asked, named := range spellings {
    for _, file := range named {
      if file != asked {
        inputs[filepath.Dir(file)] = true
      }
    }
  }
  for top, owned := range groups {
    if top != "" {
      worktrees = append(worktrees, top)
      common, private := gitDirectories(top)
      inputs[filepath.Join(common, "info", "exclude")] = true
      inputs[filepath.Join(private, "index")] = true
    }
    for _, file := range owned {
      for directory := filepath.Dir(file); !visited[directory]; directory = filepath.Dir(directory) {
        visited[directory] = true
        if top == "" {
          inputs[filepath.Join(directory, ".git")] = true
          continue
        }
        inputs[filepath.Join(directory, ".gitignore")] = true
        if directory == top {
          break
        }
        // A repository created here takes the files below it.
        inputs[filepath.Join(directory, ".git")] = true
      }
    }
  }
  slices.Sort(worktrees)
  return slices.Sorted(maps.Keys(inputs)), worktrees
}

// gitRepositories finds the physical place of a directory and the worktree root
// that holds it, asking the disk once per directory.
type gitRepositories struct {
  tops     map[string]string
  physical map[string]string
}

func newGitRepositories() *gitRepositories {
  return &gitRepositories{tops: map[string]string{}, physical: map[string]string{}}
}

// group divides the paths to ask about by their worktree root, with "" for
// those no repository holds. spellings gives the files each path stands for.
func (r *gitRepositories) group(files []string) (groups, spellings map[string][]string) {
  groups, spellings = map[string][]string{}, map[string][]string{}
  for _, file := range files {
    path := r.locate(file)
    if _, known := spellings[path]; !known {
      top := r.top(filepath.Dir(path))
      groups[top] = append(groups[top], path)
    }
    spellings[path] = append(spellings[path], file)
  }
  return groups, spellings
}

// locate is the file below the physical place of its directory. A file that is
// a link itself keeps its name, since Git tracks the link. Without a link
// before it the file keeps the spelling it has, and so does one whose
// directory cannot be resolved. A Windows junction is a link here
// (samchon/ttsc#2719).
func (r *gitRepositories) locate(file string) string {
  directory := filepath.Dir(file)
  physical, known := r.physical[directory]
  if !known {
    physical = directory
    if resolved := configevaluations.PhysicalPath(directory); resolved != nil {
      physical = *resolved
    }
    r.physical[directory] = physical
  }
  if physical == directory {
    return file
  }
  return filepath.Join(physical, filepath.Base(file))
}

// top is the nearest directory, from the given one upward, with a .git entry.
// Submodules and linked worktrees have a file there instead of a directory.
func (r *gitRepositories) top(directory string) string {
  if top, known := r.tops[directory]; known {
    return top
  }
  top := ""
  if _, err := os.Lstat(filepath.Join(directory, ".git")); err == nil {
    top = directory
  } else if parent := filepath.Dir(directory); parent != directory {
    top = r.top(parent)
  }
  r.tops[directory] = top
  return top
}

// gitDirectories are the repository's shared directory, which holds the
// exclude file, and the worktree's own, which holds the index. Both are
// top/.git unless that is a file naming the worktree's directory, which then
// names the shared one in its commondir file.
func gitDirectories(top string) (common, private string) {
  private = filepath.Join(top, ".git")
  if named, ok := gitPathFile(private, "gitdir:", top); ok {
    private = named
  }
  if named, ok := gitPathFile(filepath.Join(private, "commondir"), "", private); ok {
    return named, private
  }
  return private, private
}

// gitPathFile reads a file of Git that holds one path after a prefix, resolved
// against base.
func gitPathFile(file, prefix, base string) (string, bool) {
  content, err := os.ReadFile(file)
  if err != nil {
    return "", false
  }
  named, ok := strings.CutPrefix(strings.TrimSpace(string(content)), prefix)
  if named = strings.TrimSpace(named); !ok || named == "" {
    return "", false
  }
  if !filepath.IsAbs(named) {
    named = filepath.Join(base, named)
  }
  return filepath.Clean(named), true
}

// gitIgnoreQuery is the check-ignore input that asks about the files, each
// ended by a NUL byte.
func gitIgnoreQuery(files []string) string {
  return strings.Join(files, "\x00") + "\x00"
}

// gitIgnoredAnswer lists the paths of a NUL-delimited check-ignore output.
func gitIgnoredAnswer(out string) []string {
  return strings.FieldsFunc(out, func(char rune) bool { return char == 0 })
}
