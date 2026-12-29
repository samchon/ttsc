package evidence

import (
  "os"
  "path/filepath"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// extendTypeScriptInventoriesMatched scans only Program files matched by at
// least one configured TypeScript glob while sharing the caller's path resolver.
// Unmatched Program files (such as sibling workspace packages or node_modules
// declarations in a single-Program workspace) stay unscanned unless a loader
// traversal reaches them lazily.
func extendTypeScriptInventoriesMatched(
  project string,
  sources []*shimast.SourceFile,
  config graphConfig,
  inventories map[string]*artifactInventory,
  governed map[string]bool,
  paths *typeScriptSourcePaths,
  cache *typeScriptInventoryCache,
) {
  bases := typeScriptMatchBases(config, paths)
  if len(bases) == 0 {
    return
  }
  for _, file := range sources {
    if !isTypeScriptPath(string(file.FileName())) {
      continue
    }
    for _, entry := range bases {
      base := entry.base
      relative, ok := entry.relativeOfFile(file)
      if !ok || !isTypeScriptPath(relative) || !entry.globs.matches(relative) {
        continue
      }
      address := base.addressOf(relative)
      if governed != nil {
        governed[address.Key] = true
      }
      if inventories[address.Key] != nil {
        continue
      }
      inventories[address.Key] = cache.scanForProject(project, address, file)
    }
  }
}

// typeScriptBaseProblems reports every declared TypeScript root that is not an
// existing directory and marks the population behind it failed.
//
// The other two claim-capable kinds get this from their loaders: the Markdown
// and Prisma walkers meet the root before they list anything, report it, and
// record a population failure that suppresses the glob diagnostic as its
// derivative. TypeScript materializes from `ctx.Sources` and walks nothing, so
// no loader is ever in a position to notice, and the population came back
// healthy and empty — which routed the author to `matched no typescript files`
// and a lecture on glob syntax for a mistake that was one directory name. The
// rule had already computed the right sentence and used it as a boolean.
//
// Recording the failure rather than only reporting the string is what makes the
// three kinds converge: health alone now decides that the claim stays active,
// and the population it names is the one the author has to repair.
//
// Check passes claim populations here. Rooted references validate their disk
// directories after claim activation in materializeRootedTypeScriptReference.
func typeScriptBaseProblems(
  config graphConfig,
  inputs evidenceInputReader,
  inventories map[string]*artifactInventory,
) graphDiagnostics {
  problems := graphDiagnostics{}
  for _, base := range configuredBases(config, artifactTypeScript) {
    problem := baseDirectoryProblem(base, artifactTypeScript, inputs)
    // The stat accepts a chain of links the resolver will not finish, and this
    // kind has no walk to notice it afterwards, so the gate asks here. Without
    // it the population came back empty and the claim deactivated in silence,
    // which is the state a linked root was repaired to remove.
    //
    // Only a declared root is asked. The default base is the project root the
    // host resolved, which both entry points realpath before this rule sees it,
    // and a Program spells its sources against the same root, so the first
    // comparison matches and no resolution is wanted here. Refusing anyway turns
    // a population that works into an error: measured as a graph closing at zero
    // diagnostics becoming one refusal that fails every claim on the base nearly
    // every project uses.
    //
    // A Markdown or Prisma population on that base still answers, because those
    // walkers generate the paths they compare and a link they cannot resolve
    // leaves them nothing to walk; a project declaring neither has nothing that
    // reports it. A chain long enough to survive the host's own realpath is
    // longer than the platform follows, so this is the residue of a shape
    // production does not reach rather than a hole in what it does.
    if problem == "" && !base.Default {
      if _, resolved := resolvedBaseDirectory(base, inputs); !resolved {
        problem = unresolvedBaseProblem(base, artifactTypeScript)
      }
    }
    if problem == "" {
      continue
    }
    recordPopulationFailure(inventories, artifactTypeScript, base)
    problems = problems.add(populationSeverity(config, artifactTypeScript, base, "", "*", false), problem)
  }
  return problems
}

// isTypeScriptPath is asked once per source file per configured base on every
// rebuild, so it compares the suffix in place rather than lowercasing the whole
// path into a fresh string to answer four fixed questions.
func isTypeScriptPath(path string) bool {
  for _, suffix := range []string{".ts", ".tsx", ".mts", ".cts"} {
    if len(path) >= len(suffix) &&
      strings.EqualFold(path[len(path)-len(suffix):], suffix) {
      return true
    }
  }
  return false
}

// typeScriptMatchBase pairs a configured base with the directory a Program
// source path is measured against.
//
// This kind walks nothing, so link resolution can look like a problem for the
// walkers alone. It is not: `os.Stat`
// accepts a linked root as a directory, and a Program reports whatever path its
// tsconfig resolved, so when the two disagree about the link every source fails
// the comparison, the claim selects nothing, and it deactivates without a word.
// Measured before the repair: a claim rooted at a junction over its own project
// produced no diagnostic at all.
//
// A Program may report a source through a link at the project root, at a
// configured base, or inside it. Resolve the source and base through the same
// filesystem rule, then compare once. Addresses still use the declared base.
// Source directories are memoized for the whole population pass, so multiple
// configured bases do not each traverse the same chain for every source.
type typeScriptMatchBase struct {
  base     populationBase
  resolved string
  paths    *typeScriptSourcePaths
  // globs are the sets that select Program sources below this base.
  globs populationGlobs
}

func newTypeScriptSourcePaths(root string, inputs evidenceInputReader) *typeScriptSourcePaths {
  paths := &typeScriptSourcePaths{
    project:     root,
    inputs:      inputs,
    directories: map[string]string{},
    settledDirs: map[string]bool{},
    files:       map[string]string{},
  }
  if root != "" {
    paths.resolveDirectory(root)
  }
  return paths
}

func typeScriptMatchBases(
  config graphConfig,
  paths *typeScriptSourcePaths,
) []typeScriptMatchBase {
  bases := configuredBases(config, artifactTypeScript)
  if len(bases) == 0 {
    return nil
  }
  entries := make([]typeScriptMatchBase, 0, len(bases))
  for _, base := range bases {
    // The declared-root gate reports a chain it cannot finish. A partial
    // resolution is not a comparison base, so keep the declared spelling when
    // the resolver stops short.
    resolved, ok := resolvedBaseDirectory(base, paths.inputs)
    if !ok {
      resolved = base.Absolute
    }
    entries = append(entries, typeScriptMatchBase{
      base:     base,
      resolved: paths.resolveDirectory(resolved),
      paths:    paths,
      globs:    configuredGlobs(config, artifactTypeScript, base),
    })
  }
  return entries
}

func (entry typeScriptMatchBase) relativeOfFile(file *shimast.SourceFile) (string, bool) {
  return relativeProjectPath(entry.resolved, entry.paths.resolveFile(file))
}

// typeScriptSourcePaths resolves each Program path once and each parent
// directory once per population pass. The Program may spell the same file
// through another link, while a base has already resolved to its target.
type typeScriptSourcePaths struct {
  project     string
  inputs      evidenceInputReader
  directories map[string]string
  settledDirs map[string]bool
  files       map[string]string
  // physical answers a Program source's link-free path; nil asks the disk.
  physical func(fileName string) (string, bool)
}

// resolveDirectory memoizes canonicalized directories recursively by parent so
// deep trees resolve each shared ancestor once instead of re-walking every
// ancestor component via resolveLinkedPath for every leaf directory.
func (paths *typeScriptSourcePaths) resolveDirectory(directory string) string {
  cleaned := filepath.Clean(filepath.FromSlash(directory))
  if resolved, ok := paths.directories[cleaned]; ok {
    return resolved
  }
  parent := filepath.Dir(cleaned)
  if parent != cleaned {
    parentResolved := paths.resolveDirectory(parent)
    if paths.settledDirs[parent] {
      candidate := filepath.Join(filepath.FromSlash(parentResolved), filepath.Base(cleaned))
      // Go's Lstat reports IsDir()==false for both POSIX symlinks (ModeSymlink)
      // and Windows directory junctions (ModeIrregular), so a true answer
      // proves the leaf itself is a real directory with no link to follow.
      info, err := paths.inputs.Lstat(candidate)
      if err == nil && info.IsDir() {
        // The parent is already physical and this leaf is a real directory.
        // EvalSymlinks would walk every ancestor again for each directory.
        resolved := filepath.ToSlash(candidate)
        if strings.Contains(filepath.Base(cleaned), "~") {
          if evaluated, evalErr := paths.inputs.EvalSymlinks(candidate); evalErr == nil {
            resolved = filepath.ToSlash(evaluated)
          }
        }
        paths.directories[cleaned] = resolved
        paths.settledDirs[cleaned] = true
        return resolved
      } else if err != nil && os.IsNotExist(err) {
        // The leaf itself is absent (not a broken link, which Lstat returns with
        // err == nil). Because parentResolved is already settled and canonical,
        // joining the missing leaf matches canonicalTypeScriptDirectory without
        // re-walking settled ancestors.
        resolved := filepath.ToSlash(candidate)
        paths.directories[cleaned] = resolved
        return resolved
      }
    }
  }
  resolved, settled := canonicalTypeScriptDirectory(cleaned, paths.inputs)
  paths.directories[cleaned] = resolved
  if settled {
    paths.settledDirs[cleaned] = true
  }
  return resolved
}

func (paths *typeScriptSourcePaths) resolveFile(file *shimast.SourceFile) string {
  name := string(file.FileName())
  if paths.physical != nil {
    if resolved, ok := paths.physical(name); ok {
      return filepath.ToSlash(resolved)
    }
  }
  cleaned := filepath.Clean(filepath.FromSlash(name))
  if resolved, ok := paths.files[cleaned]; ok {
    return resolved
  }
  directory := filepath.Dir(cleaned)
  physical := paths.resolveDirectory(directory)
  candidate := filepath.Join(filepath.FromSlash(physical), filepath.Base(cleaned))
  if paths.settledDirs[directory] {
    if settled, ok := resolveSettledRegularFile(candidate, paths.inputs); ok {
      resolved := filepath.ToSlash(settled)
      paths.files[cleaned] = resolved
      return resolved
    }
  }
  if evaluated, err := paths.inputs.EvalSymlinks(candidate); err == nil {
    candidate = evaluated
  }
  resolved := filepath.ToSlash(candidate)
  paths.files[cleaned] = resolved
  return resolved
}

func relativeProjectPath(root string, absolute string) (string, bool) {
  if root == "" || absolute == "" {
    return "", false
  }
  // A source file usually sits below the base that is asking, spelled the same
  // way. Answering that from the two strings keeps the general path machinery
  // off a loop that runs once per file per base on every rebuild.
  if inside, ok := containedProjectPath(root, absolute); ok {
    return inside, true
  }
  relative, inside := pathidentity.SystemRelative(root, absolute)
  return strings.ReplaceAll(relative, "\\", "/"), inside
}

// containedProjectPath answers the ordinary case of one path sitting below
// another: same spelling, one separator between them, and nothing left to
// normalize. It declines anything else so the general form still decides.
//
// The prefix comparison is exact, because the general form tells letter case
// apart everywhere but on Windows. Folding it here would admit a sibling that
// the general form rejects, while declining leaves the answer to that form.
func containedProjectPath(root string, absolute string) (string, bool) {
  if len(absolute) <= len(root)+1 ||
    absolute[:len(root)] != root {
    return "", false
  }
  if separator := absolute[len(root)]; separator != '/' && separator != '\\' {
    return "", false
  }
  relative := absolute[len(root)+1:]
  if strings.ContainsRune(relative, '\\') {
    return "", false
  }
  for segment := range strings.SplitSeq(relative, "/") {
    if segment == "" || segment == "." || segment == ".." {
      return "", false
    }
  }
  return relative, true
}
