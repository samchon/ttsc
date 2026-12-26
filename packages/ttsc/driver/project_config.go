package driver

import (
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// IsProjectConfig reports whether name identifies a config of the Program,
// including inherited configs and project references. Both the driver and
// lint must reload when an import exposes one of these inputs as a source.
//
// @evidence contracts/common.md#principled-implementation The root command line, the compiler's resolved references and their extended files identify the inputs that a source update cannot replace.
// @evidence contracts/common.md#clear-and-simple-design Driver and lint use one identity check for each config and its bases.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A JSON import alone cannot certify that a file is safe to edit in place.
// @evidence contracts/common.md#meaningful-documentation The summary identifies the covered config graph and the reload decision.
// @evidence contracts/portability.md#os-neutral-implementation The compiler's path keys and the supplied filesystem's real paths handle case and links.
// @evidence contracts/performance.md#efficient-algorithms Stop at the first matching input. Visit each resolved reference at most once without copying lists of extended files.
// @evidence contracts/performance.md#reuse-equivalent-work Resolve the candidate at most once and only when a lexical comparison is insufficient.
// @evidence contracts/performance.md#bound-retention-and-release-resources No path or Program survives the lookup through this function.
func IsProjectConfig(program *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, disk vfs.FS, name tspath.RootedFilePath) bool {
  return projectInput(program, parsed, disk, name, nil)
}

// ManifestAliases indexes the renamed package.json targets of one set of
// resolutions (#3331, #3370). Config holds the parsed project's reads. Graph
// holds those of the Program, including project references. Rebuilding the
// graph keeps Config. Start a fresh index whenever either list or links change.
// The zero value checks the Program's package cache alone.
//
// @evidence contracts/common.md#principled-implementation Config resolution reads package manifests separately from source imports. Both can use a link to the same JSON source.
// @evidence contracts/common.md#clear-and-simple-design The host owns this index alongside its resolution lifetime.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A physical path identifies the supplied file independently of its text.
// @evidence contracts/common.md#meaningful-documentation The summary specifies initialization and invalidation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type stores compiler path keys. IsResolutionInput supplies the filesystem.
// @evidenceExclude contracts/performance.md#efficient-algorithms IsResolutionInput owns the lookup.
// @evidence contracts/performance.md#reuse-equivalent-work Nil targets mean no query has needed the index. A populated index covers the current resolutions.
// @evidence contracts/performance.md#bound-retention-and-release-resources One spelling per manifest read in the active config and graph, plus one key per renamed target. No Program or file text.
type ManifestAliases struct {
  Config  []tspath.RootedFilePath
  Graph   []tspath.RootedFilePath
  targets map[tspath.PathKey]struct{}
}

// IsResolutionInput reports whether a JSON edit needs a project reload.
// A manifest and its aliases can change bindings even when the imported JSON
// keeps the same shape. Configs include inherited and referenced projects.
//
// @evidence contracts/common.md#principled-implementation Check the candidate against both the parsed configs and the manifests that supplied package information.
// @evidence contracts/common.md#clear-and-simple-design Lint and Session share one comparison for both kinds of input.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual manifest reads supply paths. Equal content establishes no identity.
// @evidence contracts/common.md#meaningful-documentation The summary names the JSON inputs and the effect on reuse.
// @evidence contracts/portability.md#os-neutral-implementation Both spellings use the supplied disk's real paths and the Program's case policy.
// @evidence contracts/performance.md#efficient-algorithms Visit configs at most once per candidate. Only the first ordinary JSON query walks recorded manifest reads or the package cache.
// @evidence contracts/performance.md#reuse-equivalent-work Share the member identity between config and manifest comparisons and the manifest index across JSON members.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only renamed targets enter the index. No Program or text survives the call through this method.
func (aliases *ManifestAliases) IsResolutionInput(program *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, disk vfs.FS, name tspath.RootedFilePath) bool {
  return projectInput(program, parsed, disk, name, aliases)
}

// A nil index limits the lookup to configs for IsProjectConfig.
func projectInput(program *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, disk vfs.FS, name tspath.RootedFilePath, aliases *ManifestAliases) bool {
  if aliases != nil && strings.EqualFold(name.BaseName(), "package.json") {
    return true
  }
  if program == nil {
    return false
  }
  key := shimcompiler.ProgramPathKey(program, name)
  identity := func(path tspath.RootedFilePath) tspath.PathKey {
    return shimcompiler.ProgramPathKey(program, tspath.RootedFilePath(disk.Realpath(tspath.RootedPath(path))))
  }
  var physical tspath.PathKey
  matches := func(path tspath.RootedFilePath) bool {
    if shimcompiler.ProgramPathKey(program, path) == key {
      return true
    }
    if physical == "" {
      physical = identity(name)
    }
    return identity(path) == physical
  }
  uses := func(config *tsoptions.ParsedCommandLine) bool {
    if config == nil || config.ConfigFile == nil || config.ConfigFile.SourceFile == nil {
      return false
    }
    if matches(config.ConfigName()) {
      return true
    }
    for _, path := range config.ExtendedSourceFiles() {
      if matches(path) {
        return true
      }
    }
    return false
  }
  if uses(parsed) {
    return true
  }
  found := false
  program.RangeResolvedProjectReference(func(path tspath.PathKey, config, _ *tsoptions.ParsedCommandLine, _ int) bool {
    found = path == key || uses(config)
    return !found
  })
  if found || aliases == nil {
    return found
  }
  if physical == "" {
    physical = identity(name)
  }
  if strings.EqualFold(physical.BaseName(), "package.json") {
    return true
  }
  // The resolver for extends can read a manifest that never enters the
  // Program's module cache. Only the selected base is in ExtendedSourceFiles.
  if aliases.targets == nil {
    aliases.targets = make(map[tspath.PathKey]struct{})
    add := func(path tspath.RootedFilePath) {
      target := identity(path)
      if !strings.EqualFold(target.BaseName(), "package.json") {
        aliases.targets[target] = struct{}{}
      }
    }
    for _, path := range aliases.Config {
      add(path)
    }
    for _, path := range aliases.Graph {
      add(path)
    }
    if len(aliases.Config) == 0 && len(aliases.Graph) == 0 {
      for _, info := range program.PackageJsonCacheEntries {
        if info.Exists() {
          add(info.PackageDirectory.ResolveFile("package.json"))
        }
      }
    }
  }
  _, found = aliases.targets[physical]
  return found
}
