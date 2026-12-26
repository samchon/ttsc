// gen_shims:hand-maintained

package compiler

import (
  "slices"
  "strings"
  "sync"

  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// MissedLookupRecorder remembers absent paths and successful manifest reads.
// A host puts it below the cache that a Program is built through, so each
// path is asked once. A manifest can select a base config outside the
// Program's module resolver (#3370).
//
// @evidence contracts/common.md#principled-implementation The compiler decides every import by the existence answers of its filesystem, so the failed ones are all that a returning file can change.
// @evidence contracts/common.md#clear-and-simple-design The recorder changes no answer and embeds the disk for everything else.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler itself reads the package.json files. No package search is reconstructed.
// @evidence contracts/common.md#meaningful-documentation The prose states what is remembered and where the recorder belongs.
// @evidence contracts/portability.md#os-neutral-implementation Paths keep the spelling the compiler asked with, and the disk decides existence.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds state; its methods state their costs.
// @evidence contracts/performance.md#reuse-equivalent-work The answers of the load itself serve every later question about a rewritten file.
// @evidence contracts/performance.md#bound-retention-and-release-resources One path per miss or successful manifest read of one load, transferred by TakeConfig or Settle.
type MissedLookupRecorder struct {
  innervfs.FS
  mutex   sync.Mutex
  settled bool
  missed  MissedLookups
}

// RecordMissedLookups returns a recorder over disk that has missed nothing yet.
//
// @evidence contracts/common.md#principled-implementation Every answer comes from disk.
// @evidence contracts/common.md#clear-and-simple-design One constructor stores the disk.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is asked ahead of the compiler.
// @evidence contracts/common.md#meaningful-documentation The prose states the initial state.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns one field.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction shares nothing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources MissedLookupRecorder states what it holds.
func RecordMissedLookups(disk innervfs.FS) *MissedLookupRecorder {
  return &MissedLookupRecorder{FS: disk}
}

// ReadFile records package manifests that can also be imported under a
// different name. Both configuration and source resolution use this disk.
//
// @evidence contracts/common.md#principled-implementation A successful read supplies the manifest text that selects a config or a module.
// @evidence contracts/common.md#clear-and-simple-design The filesystem sees both upstream resolvers without repeating either search.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The package.json convention is common to both resolvers.
// @evidence contracts/common.md#meaningful-documentation The summary explains the additional observation.
// @evidence contracts/portability.md#os-neutral-implementation Retain the requested spelling and leave case and link identity to the querying host.
// @evidence contracts/performance.md#efficient-algorithms Check the basename once per successful read. Only manifests take the recorder lock.
// @evidence contracts/performance.md#reuse-equivalent-work The existing cached disk supplies each read and later requests share its observation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only requested names survive until the owner takes them. No text is held.
func (r *MissedLookupRecorder) ReadFile(file tspath.RootedFilePath) (string, bool) {
  text, ok := r.FS.ReadFile(file)
  if ok && strings.EqualFold(file.BaseName(), "package.json") {
    r.mutex.Lock()
    if !r.settled {
      r.missed.Manifests = append(r.missed.Manifests, file)
    }
    r.mutex.Unlock()
  }
  return text, ok
}

// TakeConfig transfers all lookups so far to the parsed config. The parser
// can select a fallback after missing an earlier candidate (#3396). Keep
// those misses alongside the manifest names until the next config parse.
// Later reads belong to the graph and transfer at Settle.
//
// @evidence contracts/common.md#principled-implementation The host calls this after parsing the project, before constructing its Program.
// @evidence contracts/common.md#clear-and-simple-design One transfer separates the two lifetimes without a second recorder.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every resolver uses the same phase boundary.
// @evidence contracts/common.md#meaningful-documentation The summary identifies timing and ownership.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No filesystem operation.
// @evidence contracts/performance.md#efficient-algorithms Transfer three slice headers under the recorder lock.
// @evidence contracts/performance.md#reuse-equivalent-work The host keeps the names as long as it reuses the parsed config.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller takes the lists and the recorder drops them.
func (r *MissedLookupRecorder) TakeConfig() MissedLookups {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  config := r.missed
  r.missed = MissedLookups{}
  return config
}

// FileExists asks the disk and remembers a missing file.
//
// @evidence contracts/common.md#principled-implementation The disk's answer is returned unchanged.
// @evidence contracts/common.md#clear-and-simple-design One question and one append.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is replaced or delayed.
// @evidence contracts/common.md#meaningful-documentation The prose states the effect.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The disk owns path handling.
// @evidence contracts/performance.md#efficient-algorithms A miss adds one append under a lock that nothing slow holds.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The cache above asks once per path.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources MissedLookupRecorder states what it holds.
func (r *MissedLookupRecorder) FileExists(file tspath.RootedFilePath) bool {
  if r.FS.FileExists(file) {
    return true
  }
  r.mutex.Lock()
  defer r.mutex.Unlock()
  if !r.settled {
    r.missed.Files = append(r.missed.Files, file)
  }
  return false
}

// DirectoryExists asks the disk and remembers a missing directory.
//
// @evidence contracts/common.md#principled-implementation The resolver leaves out every file of a directory it did not find, so the directory stands for them.
// @evidence contracts/common.md#clear-and-simple-design One question and one append.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is replaced or delayed.
// @evidence contracts/common.md#meaningful-documentation The prose states the effect.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The disk owns path handling.
// @evidence contracts/performance.md#efficient-algorithms A miss adds one append under a lock that nothing slow holds.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The cache above asks once per path.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources MissedLookupRecorder states what it holds.
func (r *MissedLookupRecorder) DirectoryExists(directory tspath.RootedDirectoryPath) bool {
  if r.FS.DirectoryExists(directory) {
    return true
  }
  r.mutex.Lock()
  defer r.mutex.Unlock()
  if !r.settled {
    r.missed.Directories = append(r.missed.Directories, directory)
  }
  return false
}

// Settle returns missed paths and remaining manifest reads. Recording ends
// here, once the host has built its Program.
//
// @evidence contracts/common.md#principled-implementation Later questions of an emit or a check resolve nothing for the built Program.
// @evidence contracts/common.md#clear-and-simple-design The record changes its owner once.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No miss is left out.
// @evidence contracts/common.md#meaningful-documentation The prose states the moment and the effect.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing is asked.
// @evidenceExclude contracts/performance.md#efficient-algorithms The lists are handed over without a copy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The method coordinates no reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The recorder keeps no path afterwards, however long the filesystem above it lives.
func (r *MissedLookupRecorder) Settle() MissedLookups {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  missed := r.missed
  r.settled, r.missed = true, MissedLookups{}
  return missed
}

// MissedLookups holds absence observations and the manifest reads left on
// the recorder. Members indexes the absences. Hosts index aliases on demand.
//
// @evidence contracts/common.md#principled-implementation Files and directories are kept apart, since a path that is no directory can be a file that was found.
// @evidence contracts/common.md#clear-and-simple-design File misses, directory misses and successful manifest reads use separate lists.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The record executes nothing.
// @evidence contracts/common.md#meaningful-documentation The prose states what the lists hold.
// @evidence contracts/portability.md#os-neutral-implementation Paths are the compiler's own rooted paths.
// @evidenceExclude contracts/performance.md#efficient-algorithms The record chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record coordinates no reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns all three lists.
type MissedLookups struct {
  Files       []tspath.RootedFilePath
  Directories []tspath.RootedDirectoryPath
  Manifests   []tspath.RootedFilePath
}

// MissedMembers knows the files of one Program that its own resolutions looked
// for and did not find. Such a file was gone for a moment while the Program was
// built, and was read before or after. Its text is that of the disk, and what
// the Program says about its importers is still outdated (samchon/ttsc#2884).
// The zero value knows none.
//
// @evidence contracts/common.md#principled-implementation A member that a lookup missed is the only member whose return can change a resolution of the Program.
// @evidence contracts/common.md#clear-and-simple-design Files and directories with known targets use member keys. Has resolves the remaining spellings only when they return.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every way an import can miss a file ends in a failed lookup, so none is listed by its kind.
// @evidence contracts/common.md#meaningful-documentation The prose states how such a member comes about and why it matters.
// @evidence contracts/portability.md#os-neutral-implementation Members are the compiler's own path keys.
// @evidenceExclude contracts/performance.md#efficient-algorithms MissedLookups.Members and Has state their costs.
// @evidence contracts/performance.md#reuse-equivalent-work One pass after a load serves every question until the next one.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each distinct missed spelling for a member, ancestor or unresolved directory is retained once until the next load.
type MissedMembers struct {
  // Several directory links can lead to one member or ancestor. Their original
  // lookup paths can start resolving independently (samchon/ttsc#3103).
  files       map[tspath.PathKey]map[tspath.RootedFilePath]struct{}
  directories map[tspath.PathKey]map[tspath.RootedDirectoryPath]struct{}
  // An absent package can return with links below its root (#3229). Keep
  // those spellings together so one negative probe still covers them all.
  unresolved unresolvedPaths
  packages   map[tspath.RootedDirectoryPath]unresolvedPaths
}

// A nil set means the directory itself was missed. Otherwise only the
// named files were missed.
type unresolvedPaths map[tspath.RootedDirectoryPath]map[tspath.RootedFilePath]struct{}

func rememberMiss[T comparable](index map[tspath.PathKey]map[T]struct{}, key tspath.PathKey, path T) {
  paths := index[key]
  if paths == nil {
    paths = make(map[T]struct{})
    index[key] = paths
  }
  paths[path] = struct{}{}
}

// Shared ancestors already have their whole chain in the index.
func indexMissedParents(above map[tspath.PathKey]struct{}, file tspath.PathKey) {
  for directory := file.Parent(); ; directory = directory.Parent() {
    if _, seen := above[directory]; seen {
      return
    }
    above[directory] = struct{}{}
  }
}

// Members selects the lookups that concern a file of program, the Program they
// were missed for. The disk follows directory links (#3229) and file links
// whose targets are visible when the load settles (#3373).
//
// @evidence contracts/common.md#principled-implementation A directory link preserves a basename. A file link can change it. Keep the Program key of a linked source when the directory and file routes reach the same target.
// @evidence contracts/common.md#clear-and-simple-design Both kinds of link use the same member index. A spelling that the disk still cannot identify needs a report of that spelling if it appears independently.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing directory can return its own spelling from Realpath. Only the disk after restoration can identify that target.
// @evidence contracts/common.md#meaningful-documentation The prose names both inputs.
// @evidence contracts/portability.md#os-neutral-implementation The Program's case policy makes the keys and the disk resolves the links.
// @evidence contracts/performance.md#efficient-algorithms Visit each member, distinct ancestor and lookup. Each distinct file miss costs at most one Stat. Resolve a member's own spelling only when a linked parent selects it and the leaf points elsewhere. Multiple names share a root check that skips all leaves of an absent package.
// @evidence contracts/performance.md#reuse-equivalent-work Repeated spellings share the leaf probe. Aliases of a linked member share its target. Files and directories share one existence answer per package spelling within this index.
// @evidence contracts/performance.md#bound-retention-and-release-resources The distinct spelling set and one deferred file per package end with this call. Retain matching lookups and unresolved candidates until the next load.
func (m MissedLookups) Members(program *Program, disk innervfs.FS) MissedMembers {
  members, _ := m.MembersWithConfig(program, disk, MissedLookups{})
  return members
}

// MembersWithConfig indexes graph and config misses separately, in that
// order. A graph rebuild can introduce a new member for an old config miss.
// Only a config parse can replace that decision (#3396).
//
// @evidence contracts/common.md#principled-implementation Each resolution phase keeps its failed paths. Both use the current Program's members and current link targets.
// @evidence contracts/common.md#clear-and-simple-design Callers that can rebuild just the graph can distinguish a required config reload.
// @evidence contracts/common.md#prohibited-implementation-shortcuts File and directory answers come from the resolvers themselves.
// @evidence contracts/common.md#meaningful-documentation The summary gives the result order and when to rebuild both indexes.
// @evidence contracts/portability.md#os-neutral-implementation Program keys and the supplied filesystem determine identity.
// @evidence contracts/performance.md#efficient-algorithms One pass collects only the names and ancestors needed by either phase. Each phase visits its own lookups with the bounds of Members.
// @evidence contracts/performance.md#reuse-equivalent-work Both indexes share the member summaries. Only a new graph requires new summaries.
// @evidence contracts/performance.md#bound-retention-and-release-resources The summaries are local. The host replaces both indexes with the graph.
func (m MissedLookups) MembersWithConfig(program *Program, disk innervfs.FS, config MissedLookups) (graphMembers, configMembers MissedMembers) {
  files := len(m.Files) + len(config.Files)
  directories := len(m.Directories) + len(config.Directories)
  if files+directories == 0 {
    return MissedMembers{}, MissedMembers{}
  }
  above := map[tspath.PathKey]struct{}{}
  fileNames := map[string]struct{}{}
  for _, file := range program.GetSourceFiles() {
    if files != 0 {
      fileNames[file.PathKey().BaseName()] = struct{}{}
    }
    if directories != 0 {
      indexMissedParents(above, file.PathKey())
    }
  }
  return m.indexMembers(program, disk, above, fileNames), config.indexMembers(program, disk, above, fileNames)
}

func (m MissedLookups) indexMembers(program *Program, disk innervfs.FS, above map[tspath.PathKey]struct{}, fileNames map[string]struct{}) MissedMembers {
  if len(m.Files)+len(m.Directories) == 0 {
    return MissedMembers{}
  }
  key := program.CaseSensitivity().PathKey
  found := MissedMembers{
    files:       make(map[tspath.PathKey]map[tspath.RootedFilePath]struct{}),
    directories: make(map[tspath.PathKey]map[tspath.RootedDirectoryPath]struct{}),
    unresolved:  make(unresolvedPaths),
  }
  // Cache by spelling. Different aliases of one target can move independently.
  links := map[tspath.RootedDirectoryPath]tspath.RootedDirectoryPath{}
  packages := map[tspath.RootedDirectoryPath]bool{}
  deferred := map[tspath.RootedDirectoryPath]tspath.RootedFilePath{}
  checkPackage := func(root tspath.RootedDirectoryPath, unrelated tspath.RootedFilePath) bool {
    exists, known := packages[root]
    if !known {
      // Wait for another spelling to justify checking the package (#3375).
      // A later directory miss can supply the same answer.
      if unrelated != "" && deferred[root] == "" {
        deferred[root] = unrelated
        return false
      }
      exists = disk.DirectoryExists(root)
      packages[root] = exists
    }
    return exists
  }
  follow := func(directory tspath.RootedDirectoryPath, missedDirectory bool) (tspath.RootedDirectoryPath, unresolvedPaths) {
    if target, known := links[directory]; known {
      return target, found.unresolved
    }
    root := module.NodeModulePackageRootForDirectory(directory)
    if root != "" && !checkPackage(root, "") {
      if found.packages == nil {
        found.packages = make(map[tspath.RootedDirectoryPath]unresolvedPaths)
      }
      if found.packages[root] == nil {
        found.packages[root] = make(unresolvedPaths)
      }
      return "", found.packages[root]
    }
    target := tspath.RootedDirectoryPathFromPath(disk.Realpath(directory.AsPath()))
    if target == directory && directory != root && !missedDirectory && !disk.DirectoryExists(directory) {
      found.unresolved[directory] = make(map[tspath.RootedFilePath]struct{})
    }
    links[directory] = target
    return target, found.unresolved
  }
  targets := map[tspath.PathKey]tspath.PathKey{}
  // A file link can redirect even the name inferred from a linked parent
  // (#3373). Stat avoids walking every missing component with Realpath.
  probe := func(file tspath.RootedFilePath, original, member tspath.PathKey) {
    if info := disk.Stat(file.AsPath()); info != nil && !info.IsDir() {
      target := key(disk.Realpath(file.AsPath()))
      // A root reached through a directory link can itself be a file
      // link (#3398). The Program may know just the intermediate name.
      if member != original && member != target {
        if source := program.GetSourceFileByPath(member); source != nil {
          physical, known := targets[member]
          if !known {
            physical = key(disk.Realpath(source.FileName().AsPath()))
            targets[member] = physical
          }
          if physical == target {
            rememberMiss(found.files, member, file)
          }
        }
      }
      member = target
    }
    if member != original && program.GetSourceFileByPath(member) != nil {
      rememberMiss(found.files, member, file)
    }
  }
  seen := make(map[tspath.RootedFilePath]struct{})
  for _, file := range m.Files {
    if _, duplicate := seen[file]; duplicate {
      continue
    }
    seen[file] = struct{}{}
    original := key(file.AsPath())
    member := original
    if program.GetSourceFileByPath(original) != nil {
      rememberMiss(found.files, original, file)
    } else if _, named := fileNames[original.BaseName()]; named {
      directory := file.Directory()
      parent, pending := follow(directory, false)
      files := pending[directory]
      if parent == "" && files == nil {
        files = make(map[tspath.RootedFilePath]struct{})
        pending[directory] = files
      }
      if files != nil {
        files[file] = struct{}{}
        continue
      }
      if parent != directory {
        member = key(parent.ResolveFile(file.BaseName()).AsPath())
      }
    } else if root := module.NodeModulePackageRootForDirectory(file.Directory()); root != "" && !checkPackage(root, file) {
      continue
    }
    probe(file, original, member)
  }
  for _, directory := range m.Directories {
    if module.NodeModulePackageRootForDirectory(directory) == directory {
      found.unresolved[directory] = nil
      continue
    }
    place := key(directory.AsPath())
    if _, holds := above[place]; holds {
      rememberMiss(found.directories, place, directory)
      delete(found.unresolved, directory)
      continue
    }
    target, pending := follow(directory, true)
    if target == "" || target == directory {
      // A link below a package can redirect the suffix too. Revisit
      // the directory itself even if a file below it also missed (#3229).
      pending[directory] = nil
      continue
    }
    place = key(target.AsPath())
    if _, holds := above[place]; holds {
      rememberMiss(found.directories, place, directory)
    }
  }
  for root, file := range deferred {
    if exists, known := packages[root]; !known || exists {
      original := key(file.AsPath())
      probe(file, original, original)
    }
  }
  // A package root can be missed before or after its descendants. In
  // either order its own miss must share their probe.
  for root, paths := range found.packages {
    if _, missed := found.unresolved[root]; missed {
      paths[root] = nil
      delete(found.unresolved, root)
    }
  }
  return found
}

// Has reports whether a lookup that missed one of members finds it on disk by
// now, so that only another load can say what the importers of that member mean.
// disk has to answer without a cache of the load. A host that applies several
// changes asks once for all of them.
//
// @evidence contracts/common.md#principled-implementation The missed question itself is asked again, so a member that the disk still hides from it is not reported.
// @evidence contracts/common.md#clear-and-simple-design Probe known files and ancestors first. Compare each returning directory with the current batch before probing specific files beneath it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No time and no equal text stands for the answer.
// @evidence contracts/common.md#meaningful-documentation The prose states the result, what the disk must be and who asks for several members.
// @evidence contracts/portability.md#os-neutral-implementation The disk decides existence, case and links.
// @evidence contracts/performance.md#efficient-algorithms Check each member's spellings and missed ancestors. Probe each unresolved directory once per batch, skipping descendants of absent packages. Only returning directories require indexing members or their ancestors.
// @evidence contracts/performance.md#reuse-equivalent-work Siblings share the probes for each missed ancestor within this call. Later batches ask the disk again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question retains nothing.
func (m MissedMembers) Has(disk innervfs.FS, members ...tspath.PathKey) bool {
  if len(members) == 0 || len(m.files)+len(m.directories)+len(m.unresolved)+len(m.packages) == 0 {
    return false
  }
  var checked map[tspath.PathKey]struct{}
  for _, member := range members {
    for file := range m.files[member] {
      if disk.FileExists(file) {
        return true
      }
    }
    if len(m.directories) == 0 {
      continue
    }
    for place := member.Parent(); ; place = place.Parent() {
      paths := m.directories[place]
      if len(paths) != 0 && len(members) > 1 {
        if _, done := checked[place]; done {
          break
        }
        if checked == nil {
          checked = make(map[tspath.PathKey]struct{})
        }
        checked[place] = struct{}{}
      }
      for directory := range paths {
        if disk.DirectoryExists(directory) {
          return true
        }
      }
      if place == place.Parent() {
        break
      }
    }
  }
  var above, changed map[tspath.PathKey]struct{}
  reaches := func(directory tspath.RootedDirectoryPath, files map[tspath.RootedFilePath]struct{}) bool {
    key := disk.CaseSensitivity().PathKey
    target := tspath.RootedDirectoryPathFromPath(disk.Realpath(directory.AsPath()))
    if files == nil {
      if len(members) == 1 || len(m.unresolved) == 1 && len(m.packages) == 0 {
        return slices.ContainsFunc(members, key(target.AsPath()).ContainsPath)
      }
      if above == nil {
        above = make(map[tspath.PathKey]struct{})
        for _, member := range members {
          indexMissedParents(above, member)
        }
      }
      _, holds := above[key(target.AsPath())]
      return holds
    }
    if changed == nil {
      changed = make(map[tspath.PathKey]struct{}, len(members))
      for _, member := range members {
        changed[member] = struct{}{}
      }
    }
    for file := range files {
      if _, asked := changed[key(target.ResolveFile(file.BaseName()).AsPath())]; asked && disk.FileExists(file) {
        return true
      }
    }
    return false
  }
  for directory, files := range m.unresolved {
    if disk.DirectoryExists(directory) && reaches(directory, files) {
      return true
    }
  }
  for root, paths := range m.packages {
    if !disk.DirectoryExists(root) {
      continue
    }
    for directory, files := range paths {
      if (directory == root || disk.DirectoryExists(directory)) && reaches(directory, files) {
        return true
      }
    }
  }
  return false
}
