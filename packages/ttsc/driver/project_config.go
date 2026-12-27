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
// @evidence contracts/performance.md#efficient-algorithms Visit each resolved reference once without copying lists of extended files.
// @evidence contracts/performance.md#reuse-equivalent-work Resolve the candidate at most once and only when a lexical comparison is insufficient.
// @evidence contracts/performance.md#bound-retention-and-release-resources No path or Program survives the lookup through this function.
func IsProjectConfig(program *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, disk vfs.FS, name tspath.RootedFilePath) bool {
  return projectInput(program, parsed, disk, name, nil)
}

// ManifestAliases indexes inputs of one set of resolutions. Config holds
// response files and manifests read during project parsing. Graph holds the
// Program's manifest reads. Keep Config across graph rebuilds and reset the
// index when either list or the physical paths change.
//
// @evidence contracts/common.md#principled-implementation Config resolution reads package manifests separately from source imports. Both can use a link to the same source.
// @evidence contracts/common.md#clear-and-simple-design The host owns this index alongside its resolution lifetime.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A physical path identifies the supplied file independently of its text.
// @evidence contracts/common.md#meaningful-documentation The summary specifies initialization and invalidation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type stores compiler path keys. IsResolutionInput supplies the filesystem.
// @evidenceExclude contracts/performance.md#efficient-algorithms IsResolutionInput owns the lookup.
// @evidence contracts/performance.md#reuse-equivalent-work Nil targets mean no query has needed the index. A populated index covers the current resolutions.
// @evidence contracts/performance.md#bound-retention-and-release-resources One spelling per command or manifest read and at most two keys per input. No Program or file text.
type ManifestAliases struct {
  Config  []tspath.RootedFilePath
  Graph   []tspath.RootedFilePath
  targets map[tspath.PathKey]struct{}
}

// IsResolutionInput reports whether a source edit needs a project reload.
// A manifest and its aliases can change bindings even when the imported JSON
// keeps the same shape. Configs include inherited and referenced projects.
//
// @evidence contracts/common.md#principled-implementation Check the candidate against both the parsed configs and the manifests that supplied package information.
// @evidence contracts/common.md#clear-and-simple-design Lint and Session share one comparison for both kinds of input.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual manifest reads supply paths. Equal content establishes no identity.
// @evidence contracts/common.md#meaningful-documentation The summary names the resolution inputs and the effect on reuse.
// @evidence contracts/portability.md#os-neutral-implementation Both spellings use the supplied disk's real paths and the Program's case policy.
// @evidence contracts/performance.md#efficient-algorithms Only the first query indexes project files and manifest reads. Subsequent queries compare at most two candidate keys.
// @evidence contracts/performance.md#reuse-equivalent-work Share the index while command, project and graph inputs stay valid.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only lexical and physical input keys enter the index. No Program or text survives the call through this method.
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
  var targets map[tspath.PathKey]struct{}
  if aliases == nil {
    targets = (shimcompiler.MissedLookups{}).ResolutionInputs(program, parsed, disk, nil)
  } else {
    if aliases.targets == nil {
      graph := shimcompiler.MissedLookups{Manifests: aliases.Graph}
      if len(aliases.Config) == 0 && len(graph.Manifests) == 0 {
        for _, info := range program.PackageJsonCacheEntries {
          if info.Exists() {
            graph.Manifests = append(graph.Manifests, info.PackageDirectory.ResolveFile("package.json"))
          }
        }
      }
      aliases.targets = graph.ResolutionInputs(program, parsed, disk, aliases.Config)
    }
    targets = aliases.targets
  }
  if _, found := targets[shimcompiler.ProgramPathKey(program, name)]; found {
    return true
  }
  physical := tspath.RootedFilePathFromPath(disk.Realpath(name.AsPath()))
  if aliases != nil && strings.EqualFold(physical.BaseName(), "package.json") {
    return true
  }
  _, found := targets[shimcompiler.ProgramPathKey(program, physical)]
  return found
}
