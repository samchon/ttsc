package driver

import (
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
  return found
}
