// gen_shims:hand-maintained

package compiler

import (
  "strings"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// ResolvesAnewTo reports whether an import or type reference of program that
// found no file, or another one, finds the member called name by now. A file
// that was gone for a moment while program was built can be such a member: its
// text is that of the disk, and what program says about it is still outdated
// (samchon/ttsc#2884). False when program has no such file.
//
// An import that found another file is asked again only when both files can
// answer one specifier: they share their name before the first dot, where an
// index file has its directory's. A package whose manifest falls back to a file
// of another name is therefore not noticed.
//
// @evidence contracts/common.md#principled-implementation Upstream's resolver repeats the lookup as the Program made it, and its answer is compared with the Program's.
// @evidence contracts/common.md#clear-and-simple-design The recorded resolutions select what to ask again, and one target decides.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No lookup rule is written here. The name only bounds which found imports are asked again, and the prose states what that misses.
// @evidence contracts/common.md#meaningful-documentation The prose states the race it finds, which imports count and the missed case.
// @evidence contracts/portability.md#os-neutral-implementation The supplied filesystem decides existence, case and links; names are compared without case.
// @evidence contracts/performance.md#efficient-algorithms One pass over the recorded resolutions, and one lookup for each that found nothing or a file of the same name.
// @evidence contracts/performance.md#reuse-equivalent-work The held Program answers without another load.
// @evidence contracts/performance.md#bound-retention-and-release-resources The resolver and its caches end with the call.
func ResolvesAnewTo(program *Program, name tspath.RootedFilePath, disk innervfs.FS) bool {
  file := program.GetSourceFile(name)
  if file == nil {
    return false
  }
  outdated := func(target *innerast.SourceFile) bool {
    return target == nil || target != file && strings.EqualFold(importedName(target.FileName()), importedName(file.FileName()))
  }
  // Tasks are made for the files that hold such an import alone.
  sources := map[*innerast.SourceFile]struct{}{}
  visit := func(target *module.ResolvedModule, source tspath.PathKey) {
    if outdated(loadedTarget(program, target)) {
      sources[program.GetSourceFileByPath(source)] = struct{}{}
    }
  }
  program.ForEachResolvedModule(func(resolution *module.ResolvedModule, _ string, _ core.ResolutionMode, source tspath.PathKey) {
    visit(resolution, source)
  }, nil)
  program.ForEachResolvedTypeReferenceDirective(func(resolution *module.ResolvedTypeReferenceDirective, _ string, _ core.ResolutionMode, source tspath.PathKey) {
    visit(directiveTarget(resolution), source)
  }, nil)
  if len(sources) == 0 {
    return false
  }
  var resolver *module.DefaultResolver
  for _, task := range programResolutionTasks(program, sources) {
    if task.TargetFile != "" && !outdated(program.GetSourceFile(task.TargetFile)) {
      continue
    }
    if resolver == nil {
      resolver = task.resolver(disk, task.compilerOptions)
    }
    if found, _ := task.resolve(resolver); loadedTarget(program, found) == file {
      return true
    }
  }
  return false
}

// TargetsMissedBy returns the members of program that one of its imports or type
// references found and the same one of later did not. later is a Program over the
// same config and texts, built when the disk may have moved on: an emit that
// needs trees of its own resolves again, and can write an output that names a
// file missing at that moment (samchon/ttsc#2884).
//
// @evidence contracts/common.md#principled-implementation Both Programs recorded every answer of the resolver, so the comparison needs no lookup.
// @evidence contracts/common.md#clear-and-simple-design One comparison per recorded answer of the Program that was checked.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Files are compared by what the compiler found, never by the time or order of the two builds.
// @evidence contracts/common.md#meaningful-documentation The prose states the relation of both Programs and why they can differ.
// @evidence contracts/portability.md#os-neutral-implementation Targets are the compiler's own path keys.
// @evidence contracts/performance.md#efficient-algorithms One pass over the recorded resolutions with one map lookup each.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The comparison coordinates no reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The result names files, normally none, and holds neither Program.
func TargetsMissedBy(program, later *Program) []tspath.PathKey {
  var missed []tspath.PathKey
  compare := func(then, now *module.ResolvedModule) {
    if !then.IsResolved() || now.IsResolved() && now.ResolvedPath == then.ResolvedPath {
      return
    }
    if target := loadedTarget(program, then); target != nil {
      missed = append(missed, target.PathKey())
    }
  }
  modules, directives := later.GetResolvedModules(), later.GetResolvedTypeReferenceDirectives()
  program.ForEachResolvedModule(func(resolution *module.ResolvedModule, name string, mode core.ResolutionMode, source tspath.PathKey) {
    compare(resolution, modules[source][module.ModeAwareCacheKey{Name: name, Mode: mode}])
  }, nil)
  program.ForEachResolvedTypeReferenceDirective(func(resolution *module.ResolvedTypeReferenceDirective, name string, mode core.ResolutionMode, source tspath.PathKey) {
    compare(directiveTarget(resolution), directiveTarget(directives[source][module.ModeAwareCacheKey{Name: name, Mode: mode}]))
  }, nil)
  return missed
}

// loadedTarget returns the member of program that resolution names, if any.
func loadedTarget(program *Program, resolution *module.ResolvedModule) *innerast.SourceFile {
  if !resolution.IsResolved() {
    return nil
  }
  return program.GetSourceFileForResolvedModule(resolution)
}

// importedName is the name by which an import usually asks for file.
func importedName(file tspath.RootedFilePath) string {
  name, _, _ := strings.Cut(file.BaseName(), ".")
  if strings.EqualFold(name, "index") {
    return file.Directory().BaseName()
  }
  return name
}
