// gen_shims:hand-maintained

package compiler

import (
  "slices"
  "strings"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// StoredNames compares names with the spelling the disk stores. It serves one
// batch of paths, because the disk can change before the next one.
//
// The spelling comes from the listings of the folders, as the config's file
// selection reads it. Realpath cannot tell it on every system: macOS repeats
// the letter case it was asked with (samchon/ttsc#3689, samchon/ttsc#3709).
//
// @evidence contracts/common.md#principled-implementation The compiler names a selected file by the listing of its folder, so the same listing decides whether that name still stands.
// @evidence contracts/common.md#clear-and-simple-design The compiler host, the driver session and the lint host ask one type. Each host decides itself what another spelling means for its Program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The letter case is read, never guessed from the operating system or the reported path.
// @evidence contracts/common.md#meaningful-documentation The comment states the lifetime, the source of the spelling and why Realpath is no substitute.
// @evidence contracts/portability.md#os-neutral-implementation A listing shows the stored spelling on every system.
// @evidenceExclude contracts/performance.md#efficient-algorithms Differ states the cost of a question.
// @evidence contracts/performance.md#reuse-equivalent-work Each folder is listed once for all names of the batch.
// @evidence contracts/performance.md#bound-retention-and-release-resources The listings end with the batch that owns the value.
type StoredNames struct {
  disk    innervfs.FS
  project string
  folders map[tspath.RootedDirectoryPath]map[string]struct{}
}

// NewStoredNames returns the stored names of disk for one batch of a project.
// disk has to answer without a cache of the load.
//
// @evidence contracts/common.md#principled-implementation The project folder bounds every later question.
// @evidence contracts/common.md#clear-and-simple-design Two values describe the batch.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The constructor decides nothing.
// @evidence contracts/common.md#meaningful-documentation The comment states the lifetime and what the disk must be.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Both values are the compiler's own types.
// @evidence contracts/performance.md#efficient-algorithms Nothing is listed until a name is compared.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work StoredNames holds the shared listings.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources StoredNames states the lifetime.
func NewStoredNames(disk innervfs.FS, project tspath.RootedDirectoryPath) *StoredNames {
  return &StoredNames{disk: disk, project: strings.TrimSuffix(project.AsString(), "/") + "/"}
}

// Differ reports whether a folder lists name, or a folder of it, in another
// letter case alone. The project folder and those above it have the spelling
// that the caller gave them, whatever the disk says.
//
// @evidence contracts/common.md#principled-implementation An exact entry proves the spelling. Only without one can an entry in another letter case be the same file, so an absent file differs from nothing.
// @evidence contracts/common.md#clear-and-simple-design One walk compares the leaf and its folders in the same way.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A folder that cannot be listed proves no other spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the result and where the walk ends.
// @evidence contracts/portability.md#os-neutral-implementation The names are the entries of the disk. The caller asks only where the letter case does not count.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup per folder between the name and the project. The entries are compared one by one only when the exact name is absent.
// @evidence contracts/performance.md#reuse-equivalent-work Names of one folder share its listing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources StoredNames owns the listings.
func (s *StoredNames) Differ(name tspath.RootedFilePath) bool {
  for current := name.AsPath(); !strings.HasPrefix(s.project, strings.TrimSuffix(current.AsString(), "/")+"/"); {
    folder := current.Directory()
    if folder.AsPath() == current {
      return false
    }
    entries, base := s.list(folder), current.BaseName()
    if _, stored := entries[base]; !stored {
      key := caselessName(base)
      for entry := range entries {
        if caselessName(entry) == key {
          return true
        }
      }
    }
    current = folder.AsPath()
  }
  return false
}

// caselessName gives two names one spelling exactly when the compiler's path keys
// do. Unicode folds more letters, such as the long s with s, which name two files
// on a disk that ignores letter case.
func caselessName(name string) string {
  return tspath.CaseInsensitive.Canonicalize(name)
}

func (s *StoredNames) list(folder tspath.RootedDirectoryPath) map[string]struct{} {
  names, listed := s.folders[folder]
  if !listed {
    entries := s.disk.GetAccessibleEntries(folder)
    names = make(map[string]struct{}, len(entries.Files)+len(entries.Directories))
    for _, kind := range [][]string{entries.Files, entries.Directories} {
      for _, name := range kind {
        names[name] = struct{}{}
      }
    }
    if s.folders == nil {
      s.folders = map[tspath.RootedDirectoryPath]map[string]struct{}{}
    }
    s.folders[folder] = names
  }
  return names
}

// RespelledSources decides for the members of one batch whether another load
// would name them otherwise, because the file or a folder of it was renamed in
// letter case alone (samchon/ttsc#3083, samchon/ttsc#3486). The old name still
// finds such a file with the same text, so nothing else tells.
//
// A name that never matched the disk is no rename. "files" and imports spell a
// source as they like, and every load repeats their spelling.
//
// @evidence contracts/common.md#principled-implementation A load takes the disk's spelling from three places: the file selection of a config, the automatic type packages and the target of a link. Each of them is asked again in the way the load asks it.
// @evidence contracts/common.md#clear-and-simple-design Both resident hosts of this package ask one value per batch.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The spelling of a report decides nothing, because a watcher and an editor spell a path in their own way.
// @evidence contracts/common.md#meaningful-documentation The comment states the question, the lifetime and which names are no rename.
// @evidence contracts/portability.md#os-neutral-implementation The Program supplies the case policy and the disk's listings supply the stored names on every system.
// @evidenceExclude contracts/performance.md#efficient-algorithms Has states the cost of a question.
// @evidence contracts/performance.md#reuse-equivalent-work The members of a batch share the folder listings and the answer about listed names.
// @evidence contracts/performance.md#bound-retention-and-release-resources Listings and answers end with the batch.
type RespelledSources struct {
  program *Program
  disk    innervfs.FS
  roots   map[tspath.PathKey]tspath.RootedFilePath
  names   *StoredNames
  // listed is whether a load would take another name from a listing, once a
  // member needed the answer.
  listed *bool
}

// Respelled starts the question for one batch of members of program. disk has
// to answer without a cache of the load.
//
// @evidence contracts/common.md#principled-implementation An import that was loaded first can lend its spelling to a selected source, so the names of the selection come from the load's own index.
// @evidence contracts/common.md#clear-and-simple-design The value borrows the index, the Program and the disk.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts RespelledSources makes the decision.
// @evidence contracts/common.md#meaningful-documentation The comment states the unit of a question and what the disk must be.
// @evidence contracts/portability.md#os-neutral-implementation The config folder is the compiler's own path.
// @evidence contracts/performance.md#efficient-algorithms Nothing is read until a member is asked about.
// @evidence contracts/performance.md#reuse-equivalent-work The index of the load serves every batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources RespelledSources states the lifetime.
func (m MissedMembers) Respelled(program *Program, disk innervfs.FS) *RespelledSources {
  return &RespelledSources{program: program, disk: disk, roots: m.roots, names: NewStoredNames(disk, program.CommandLine().BaseDirectory())}
}

// Has reports whether another load would name file otherwise. file is a member
// indexed by its own key, not one redirected to another installation.
//
// @evidence contracts/common.md#principled-implementation Another spelling on the disk is necessary for a rename, and a place that would hand the new one to a load makes it sufficient.
// @evidence contracts/common.md#clear-and-simple-design The stored names are compared first, and the places are asked only after a difference.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Another spelling on the disk alone forces no load, which would come again with every save.
// @evidence contracts/common.md#meaningful-documentation The comment states the result and the precondition.
// @evidence contracts/portability.md#os-neutral-implementation Realpath is asked only about links, whose targets a load names by Realpath too.
// @evidence contracts/performance.md#efficient-algorithms A member whose names stand costs the listings of its folders. The selection, the type packages and the resolutions are read only after another spelling was found.
// @evidence contracts/performance.md#reuse-equivalent-work RespelledSources shares the listings and the answer about them.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources RespelledSources owns what is kept.
func (r *RespelledSources) Has(file *innerast.SourceFile) bool {
  if !r.program.CaseSensitivity().IsCaseInsensitive() {
    return false
  }
  root, lent := r.roots[file.PathKey()]
  if !r.names.Differ(file.FileName()) && !(lent && r.names.Differ(root)) {
    return false
  }
  if r.listed == nil {
    renamed := r.selectionRenamed() || r.typePackageRenamed()
    r.listed = &renamed
  }
  return *r.listed || r.linkRenamed(file)
}

// selectionRenamed reports whether a config of program would select one of its
// files under another name. The names of a referenced project's sources come
// from its own config. Names without a config file are the caller's own.
func (r *RespelledSources) selectionRenamed() bool {
  for _, config := range selectingConfigs(r.program) {
    if config.ConfigFile == nil {
      continue
    }
    held := make(map[tspath.PathKey]tspath.RootedFilePath, len(config.FileNames()))
    for _, name := range config.FileNames() {
      held[r.program.PathKeyForFileName(name)] = name
    }
    for _, name := range config.ReloadFileNamesOfParsedCommandLine(r.disk).FileNames() {
      if before, ok := held[r.program.PathKeyForFileName(name)]; ok && before != name {
        return true
      }
    }
  }
  return false
}

// selectingConfigs returns the config of program and those of the projects it
// references.
func selectingConfigs(program *Program) []*tsoptions.ParsedCommandLine {
  configs := []*tsoptions.ParsedCommandLine{program.CommandLine()}
  program.RangeResolvedProjectReference(func(_ tspath.PathKey, config, _ *tsoptions.ParsedCommandLine, _ int) bool {
    if config != nil {
      configs = append(configs, config)
    }
    return true
  })
  return configs
}

// typePackageRenamed reports whether the folder of a type package that the
// Program took from a listing has another name.
func (r *RespelledSources) typePackageRenamed() bool {
  config := r.program.CommandLine()
  directory := config.BaseDirectory()
  held := r.program.GetResolvedTypeReferenceDirectives()[r.program.PathKeyForFileName(directory.ResolveFile(module.InferredTypesContainingFile))]
  if len(held) == 0 {
    return false
  }
  listed := module.GetAutomaticTypeDirectiveNames(config.CompilerOptions(), directory, r.disk)
  for key := range held {
    if !slices.Contains(listed, key.Name) && slices.ContainsFunc(listed, func(name string) bool { return caselessName(name) == caselessName(key.Name) }) {
      return true
    }
  }
  return false
}

// linkRenamed reports whether a load would take the spelling of file, or of a
// folder of it, from the target of a link. A relative import inside the target
// repeats the folder's spelling, so a target below the renamed folder counts
// for each file there.
func (r *RespelledSources) linkRenamed(file *innerast.SourceFile) bool {
  held := file.FileName()
  physical := tspath.RootedFilePathFromPath(r.disk.Realpath(held.AsPath()))
  if physical == held || r.program.PathKeyForFileName(physical) != file.PathKey() {
    return false
  }
  // Equal keys have the same number of components.
  end, stored := 0, strings.Split(physical.AsString(), "/")
  for index, component := range strings.Split(held.AsString(), "/") {
    if end += len(component); component != stored[index] {
      break
    }
    end++
  }
  renamed := held.AsString()[:end]
  found := false
  below := func(original, target tspath.RootedFilePath) {
    if rest, inside := strings.CutPrefix(target.AsString(), renamed); original != "" && inside && (rest == "" || rest[0] == '/') {
      found = true
    }
  }
  r.program.ForEachResolvedModule(func(resolved *module.ResolvedModule, _ string, _ core.ResolutionMode, _ tspath.PathKey) {
    below(resolved.OriginalPath, resolved.ResolvedFileName)
  }, nil)
  r.program.ForEachResolvedTypeReferenceDirective(func(resolved *module.ResolvedTypeReferenceDirective, _ string, _ core.ResolutionMode, _ tspath.PathKey) {
    below(resolved.OriginalPath, resolved.ResolvedFileName)
  }, nil)
  return found
}
