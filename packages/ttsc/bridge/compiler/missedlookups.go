// gen_shims:hand-maintained

package compiler

import (
  "slices"
  "strings"
  "sync"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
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

// ResolutionInputs indexes the files that determined the current options
// and bindings (#3450). Keep the command's response reads and config-phase
// manifests in inputs when replacing only the graph.
//
// @evidence contracts/common.md#principled-implementation The parsed project, its resolved references and actual file reads identify the inputs shared by source edits and resolution.
// @evidence contracts/common.md#clear-and-simple-design All resident hosts compare their candidates against the same file identities.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source names and contents cannot identify an alias. The compiler and disk supply both spellings.
// @evidence contracts/common.md#meaningful-documentation The summary identifies the inputs retained across a graph rebuild.
// @evidence contracts/portability.md#os-neutral-implementation The Program supplies the case policy and the host filesystem resolves links.
// @evidence contracts/performance.md#efficient-algorithms Visit each input and project reference once. A repeated file key needs no further disk lookup.
// @evidence contracts/performance.md#reuse-equivalent-work Hosts reuse the returned set while they keep the current resolutions.
// @evidence contracts/performance.md#bound-retention-and-release-resources The set holds only compiler path keys and keeps no Program or file text alive.
func (m MissedLookups) ResolutionInputs(program *Program, parsed *tsoptions.ParsedCommandLine, disk innervfs.FS, inputs []tspath.RootedFilePath) map[tspath.PathKey]struct{} {
  keys := make(map[tspath.PathKey]struct{})
  add := func(path tspath.RootedFilePath) {
    key := program.PathKeyForFileName(path)
    if _, known := keys[key]; !known {
      keys[key] = struct{}{}
      keys[program.CaseSensitivity().PathKey(disk.Realpath(path.AsPath()))] = struct{}{}
    }
  }
  visit := func(config *tsoptions.ParsedCommandLine) {
    if config == nil || config.ConfigFile == nil || config.ConfigFile.SourceFile == nil {
      return
    }
    add(config.ConfigName())
    for _, path := range config.ExtendedSourceFiles() {
      add(path)
    }
  }
  visit(parsed)
  program.RangeResolvedProjectReference(func(path tspath.PathKey, config, _ *tsoptions.ParsedCommandLine, _ int) bool {
    visit(config)
    keys[path] = struct{}{}
    return true
  })
  for _, path := range inputs {
    add(path)
  }
  for _, path := range m.Manifests {
    add(path)
  }
  return keys
}

// MissedMembers knows the files of one Program that its own resolutions looked
// for and did not find. Such a file was gone for a moment while the Program was
// built, and was read before or after. Its text is that of the disk, and what
// the Program says about its importers is still outdated (samchon/ttsc#2884).
// The zero value knows none.
//
// @evidence contracts/common.md#principled-implementation A member that a lookup missed is the only member whose return can change a resolution of the Program.
// @evidence contracts/common.md#clear-and-simple-design Known targets use member keys. Each miss records the strongest reload it requires. Has and Recovered resolve remaining spellings only when they return.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every way an import can miss a file ends in a failed lookup, so none is listed by its kind.
// @evidence contracts/common.md#meaningful-documentation The prose states how such a member comes about and why it matters.
// @evidence contracts/portability.md#os-neutral-implementation Members are the compiler's own path keys.
// @evidenceExclude contracts/performance.md#efficient-algorithms MissedLookups.Members and Has state their costs.
// @evidence contracts/performance.md#reuse-equivalent-work One pass after a load serves every question until the next one.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each distinct missed spelling for a member, ancestor or unresolved directory is retained once until the next load.
type MissedMembers struct {
  // An import can reach a file before its differently spelled root (#3486).
  roots map[tspath.PathKey]tspath.RootedFilePath
  // Several directory links can lead to one member or ancestor. Their original
  // lookup paths can start resolving independently (samchon/ttsc#3103).
  files       map[tspath.PathKey]map[tspath.RootedFilePath]missOrigin
  directories map[tspath.PathKey]map[tspath.RootedDirectoryPath]missOrigin
  // A missed target can have another name even when the Program holds
  // the target itself (#3556). Use the load's physical keys if available.
  resolveMembers bool
  aliases        map[tspath.PathKey]tspath.PathKey
  // An absent package can return with links below its root (#3229). Keep
  // those spellings together so one negative probe still covers them all.
  unresolved unresolvedPaths
  packages   map[tspath.RootedDirectoryPath]unresolvedPackage
}

// A config change replaces both the config and the graph (#3418).
type missOrigin uint8

const (
  noMiss missOrigin = iota
  graphMiss
  configMiss
)

// A graph can miss the whole directory while the config missed just one
// file in it. The file decides whether a graph rebuild alone is enough.
type unresolvedDirectory struct {
  whole, strongest missOrigin
  files            map[tspath.RootedFilePath]missOrigin
}

type unresolvedPaths map[tspath.RootedDirectoryPath]unresolvedDirectory

// A graph match leaves only packages with config misses to check (#3418).
type unresolvedPackage struct {
  paths     unresolvedPaths
  strongest missOrigin
}

func (paths unresolvedPaths) missDirectory(directory tspath.RootedDirectoryPath, origin missOrigin) {
  entry := paths[directory]
  if entry.whole >= origin {
    return
  }
  entry.whole = origin
  if origin >= entry.strongest {
    entry.strongest = origin
    entry.files = nil
  }
  paths[directory] = entry
}

func rememberMiss[T comparable](index map[tspath.PathKey]map[T]missOrigin, key tspath.PathKey, path T, origin missOrigin) {
  paths := index[key]
  if paths == nil {
    paths = make(map[T]missOrigin)
    index[key] = paths
  }
  paths[path] = max(paths[path], origin)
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
// @evidence contracts/common.md#principled-implementation Both the link and its target can be ancestors of Program files. Index each matching key under the original disk question. A file link can also change the basename.
// @evidence contracts/common.md#clear-and-simple-design Both kinds of link use the same member index. A spelling that the disk still cannot identify needs a report of that spelling if it appears independently.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing directory can return its own spelling from Realpath. Only the disk after restoration can identify that target.
// @evidence contracts/common.md#meaningful-documentation The prose names both inputs.
// @evidence contracts/portability.md#os-neutral-implementation The Program's case policy makes the keys and the disk resolves the links.
// @evidence contracts/performance.md#efficient-algorithms Visit each member, distinct ancestor and lookup. Each distinct file miss costs at most one Stat. Resolve a member's own spelling only when a linked parent selects it and the leaf points elsewhere. Multiple names share a root check that skips all leaves of an absent package.
// @evidence contracts/performance.md#reuse-equivalent-work Repeated spellings share the leaf probe. Aliases of a linked member share its target. Files and directories share one existence answer per package spelling within this index.
// @evidence contracts/performance.md#bound-retention-and-release-resources The distinct spelling set and one deferred file per package end with this call. Retain matching lookups and unresolved candidates until the next load.
func (m MissedLookups) Members(program *Program, disk innervfs.FS) MissedMembers {
  return m.MembersWithConfig(program, disk, MissedLookups{})
}

// MembersWithConfig indexes both phases against the current Program. Keep
// the raw config misses across graph rebuilds (#3396). A spelling missed in
// both phases needs only one probe and belongs to the config (#3418).
//
// @evidence contracts/common.md#principled-implementation A config reparse rebuilds the graph. Visiting config files first and retaining the strongest directory requirement preserves that priority.
// @evidence contracts/common.md#clear-and-simple-design Recovered distinguishes a required config reload. Has accepts either kind of change.
// @evidence contracts/common.md#prohibited-implementation-shortcuts File and directory answers come from the resolvers themselves.
// @evidence contracts/common.md#meaningful-documentation The summary explains which raw misses survive a graph rebuild.
// @evidence contracts/portability.md#os-neutral-implementation Program keys and the supplied filesystem determine identity.
// @evidence contracts/performance.md#efficient-algorithms One member pass distinguishes unique from shared basenames. Both phases visit each distinct file miss once. Only a folded graph with duplicates needs a pass over configured roots.
// @evidence contracts/performance.md#reuse-equivalent-work Both phases share member summaries, file probes, link resolutions and package answers. A resident Program supplies its existing source aliases.
// @evidence contracts/performance.md#bound-retention-and-release-resources Local summaries end with indexing. Each retained spelling carries its reload requirement until the host replaces the graph.
func (m MissedLookups) MembersWithConfig(program *Program, disk innervfs.FS, config MissedLookups) MissedMembers {
  var found MissedMembers
  if program.CaseSensitivity().IsCaseInsensitive() && len(program.DuplicateSourceFiles()) != 0 {
    for _, name := range program.CommandLine().FileNames() {
      key := program.PathKeyForFileName(name)
      if file := program.GetSourceFileByPath(key); file != nil && file.PathKey() == key && file.FileName() != name {
        if found.roots == nil {
          found.roots = make(map[tspath.PathKey]tspath.RootedFilePath)
        }
        found.roots[key] = name
      }
    }
  }
  files := len(m.Files) + len(config.Files)
  directories := len(m.Directories) + len(config.Directories)
  if files+directories == 0 {
    return found
  }
  if resident, ok := program.Host().FS().(*residentSourceFS); ok {
    found.aliases = resident.aliases
  } else {
    found.resolveMembers = true
  }
  above := map[tspath.PathKey]struct{}{}
  // A parent link preserves the basename. Only a repeated basename
  // can give a directly named file another member behind its parent.
  sharedNames := map[string]bool{}
  for _, file := range program.GetSourceFiles() {
    if files != 0 {
      name := file.PathKey().BaseName()
      _, seen := sharedNames[name]
      sharedNames[name] = seen
    }
    if directories != 0 {
      indexMissedParents(above, file.PathKey())
    }
  }
  key := program.CaseSensitivity().PathKey
  found.files = make(map[tspath.PathKey]map[tspath.RootedFilePath]missOrigin)
  found.directories = make(map[tspath.PathKey]map[tspath.RootedDirectoryPath]missOrigin)
  found.unresolved = make(unresolvedPaths)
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
  // When an unchanged spelling cannot identify a member, the next
  // batch must revisit the directory anyway. Defer its existence check.
  follow := func(directory tspath.RootedDirectoryPath, deferIdentity bool, origin missOrigin) (tspath.RootedDirectoryPath, unresolvedPaths) {
    if target, known := links[directory]; known {
      return target, found.unresolved
    }
    root := module.NodeModulePackageRootForDirectory(directory)
    if root != "" && !checkPackage(root, "") {
      if found.packages == nil {
        found.packages = make(map[tspath.RootedDirectoryPath]unresolvedPackage)
      }
      group := found.packages[root]
      if group.strongest < origin {
        if group.paths == nil {
          group.paths = make(unresolvedPaths)
        }
        group.strongest = origin
        found.packages[root] = group
      }
      return "", group.paths
    }
    target := tspath.RootedDirectoryPathFromPath(disk.Realpath(directory.AsPath()))
    if target == directory && directory != root && !deferIdentity && !disk.DirectoryExists(directory) {
      found.unresolved[directory] = unresolvedDirectory{}
    }
    links[directory] = target
    return target, found.unresolved
  }
  targets := map[tspath.PathKey]tspath.PathKey{}
  // A file link can redirect even the name inferred from a linked parent
  // (#3373). Stat avoids walking every missing component with Realpath.
  probe := func(file tspath.RootedFilePath, original, member tspath.PathKey, origin missOrigin) {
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
            rememberMiss(found.files, member, file, origin)
          }
        }
      }
      if target != original || program.GetSourceFileByPath(target) == nil {
        rememberMiss(found.files, target, file, origin)
      }
      return
    }
    if member != original && program.GetSourceFileByPath(member) != nil {
      rememberMiss(found.files, member, file, origin)
    }
  }
  seen := make(map[tspath.RootedFilePath]missOrigin)
  addFile := func(file tspath.RootedFilePath, origin missOrigin) {
    if seen[file] != noMiss {
      return
    }
    seen[file] = origin
    original := key(file.AsPath())
    member := original
    direct := program.GetSourceFileByPath(original) != nil
    if direct {
      rememberMiss(found.files, original, file, origin)
    }
    // The original, parent-derived and final paths can all be roots
    // of the same Program. Verify the middle one against the leaf (#3435).
    shared, named := sharedNames[original.BaseName()]
    if named && (!direct || shared) {
      directory := file.Directory()
      parent, pending := follow(directory, false, origin)
      if unresolved, waiting := pending[directory]; parent == "" || waiting {
        if unresolved.files == nil {
          unresolved.files = make(map[tspath.RootedFilePath]missOrigin)
          // Config files precede graph files, so the first wins.
          unresolved.strongest = origin
          pending[directory] = unresolved
        }
        unresolved.files[file] = origin
        if !direct {
          return
        }
      } else if parent != directory {
        member = key(parent.ResolveFile(file.BaseName()).AsPath())
      }
    } else if !direct {
      if root := module.NodeModulePackageRootForDirectory(file.Directory()); root != "" && !checkPackage(root, file) {
        return
      }
    }
    probe(file, original, member, origin)
  }
  for _, file := range config.Files {
    addFile(file, configMiss)
  }
  for _, file := range m.Files {
    addFile(file, graphMiss)
  }
  addDirectory := func(directory tspath.RootedDirectoryPath, origin missOrigin) {
    if module.NodeModulePackageRootForDirectory(directory) == directory {
      found.unresolved.missDirectory(directory, origin)
      return
    }
    original := key(directory.AsPath())
    _, logical := above[original]
    target, pending := follow(directory, !logical, origin)
    if _, waiting := pending[directory]; target == "" || waiting || target == directory && !logical {
      // A link below a package can redirect the suffix too. Revisit
      // the directory itself even if a file below it also missed (#3229).
      pending.missDirectory(directory, origin)
      return
    }
    // A logical root does not exclude another root under the real path.
    // Both notifications concern the same failed lookup (#3429).
    if logical {
      rememberMiss(found.directories, original, directory, origin)
    }
    physical := key(target.AsPath())
    if physical != original {
      rememberMiss(found.directories, physical, directory, origin)
    }
  }
  for _, directory := range m.Directories {
    addDirectory(directory, graphMiss)
  }
  for _, directory := range config.Directories {
    addDirectory(directory, configMiss)
  }
  for root, file := range deferred {
    if exists, known := packages[root]; !known || exists {
      original := key(file.AsPath())
      probe(file, original, original, seen[file])
    }
  }
  // A package root can be missed before or after its descendants. In
  // either order its own miss must share their probe.
  for root, group := range found.packages {
    if directory, missed := found.unresolved[root]; missed {
      group.paths.missDirectory(root, directory.whole)
      if group.strongest < directory.whole {
        group.strongest = directory.whole
        found.packages[root] = group
      }
      delete(found.unresolved, root)
    }
  }
  return found
}

// Respelled checks a member after its key and any package redirect have been
// checked. The first import can lend its spelling to the SourceFile. Compare
// the report and disk with the configured root in that case (#3083, #3486).
//
// @evidence contracts/common.md#principled-implementation Either the report or the disk can reveal a leaf or parent rename. A link to another key does not establish one.
// @evidence contracts/common.md#clear-and-simple-design Both resident hosts use the same comparison.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An alternate import does not authorize a rename to that spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the key precondition and which spelling wins.
// @evidence contracts/portability.md#os-neutral-implementation The Program supplies the case policy and the host supplies the current physical name.
// @evidence contracts/performance.md#efficient-algorithms A folded path needs one indexed lookup and at most one realpath.
// @evidence contracts/performance.md#reuse-equivalent-work The index belongs to the loaded graph and survives in-place edits.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This comparison retains no input.
func (m MissedMembers) Respelled(program *Program, disk innervfs.FS, file *innerast.SourceFile, reported tspath.RootedFilePath) bool {
  if !program.CaseSensitivity().IsCaseInsensitive() {
    return false
  }
  held := m.roots[file.PathKey()]
  if held == "" {
    held = file.FileName()
  }
  if reported != held {
    return true
  }
  physical := tspath.RootedFilePathFromPath(disk.Realpath(held.AsPath()))
  return physical != held && program.PathKeyForFileName(physical) == file.PathKey()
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
// @evidence contracts/performance.md#efficient-algorithms Check each member's spellings and missed ancestors. Resolve at most one physical key per distinct reported member when a target exists. Skip descendants of absent packages.
// @evidence contracts/performance.md#reuse-equivalent-work Siblings share ancestor walks. Logical and physical members share the probe for each original spelling within this call. Later batches ask the disk again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question retains nothing.
func (m MissedMembers) Has(disk innervfs.FS, members ...tspath.PathKey) bool {
  return m.recovered(disk, members, graphMiss) != noMiss
}

// Recovered checks the same batch as Has and distinguishes a required config
// reparse from a graph-only change. A config change implies moved (#3418).
//
// @evidence contracts/common.md#principled-implementation Continue after a graph recovery to detect a config recovery anywhere in the same batch. Either kind invalidates the graph.
// @evidence contracts/common.md#clear-and-simple-design The lint host can decline an update before mutating its Program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A directory can return without the file the config tried. Only an observed answer counts.
// @evidence contracts/common.md#meaningful-documentation The prose specifies the additional result and its implication.
// @evidence contracts/portability.md#os-neutral-implementation Has and Recovered use the same filesystem for every original spelling.
// @evidence contracts/performance.md#efficient-algorithms The traversal has the bounds of Has. After a graph match only config probes can change the decision.
// @evidence contracts/performance.md#reuse-equivalent-work Both results use one batch of probes. A subsequent call probes again.
// @evidence contracts/performance.md#bound-retention-and-release-resources The current batch owns any temporary member or ancestor sets. No disk answer survives this call.
func (m MissedMembers) Recovered(disk innervfs.FS, members ...tspath.PathKey) (moved, config bool) {
  reason := m.recovered(disk, members, configMiss)
  return reason != noMiss, reason == configMiss
}

// The member key chooses the candidates. The original spelling identifies
// the question shared by those candidates for the rest of this batch.
// All paths are rooted. Keep the first one without allocating a map.
type missProbes[T comparable] struct {
  one  T
  more map[T]struct{}
}

func (p *missProbes[T]) first(path T) bool {
  if p.one == path {
    return false
  }
  var empty T
  if p.one == empty {
    p.one = path
    return true
  }
  if _, done := p.more[path]; done {
    return false
  }
  if p.more == nil {
    p.more = make(map[T]struct{})
  }
  p.more[path] = struct{}{}
  return true
}

// Preserve the caller's array and its logical keys. Both routes share
// one probe of each original missed spelling.
func (m MissedMembers) withAliases(disk innervfs.FS, members []tspath.PathKey) []tspath.PathKey {
  if !m.resolveMembers && len(m.aliases) == 0 {
    return members
  }
  members = members[:len(members):len(members)]
  var resolved missProbes[tspath.PathKey]
  for _, member := range members {
    target := m.aliases[member]
    if m.resolveMembers && resolved.first(member) {
      target = disk.CaseSensitivity().PathKey(disk.Realpath(tspath.RootedPath(member)))
    }
    if target != "" && target != member {
      members = append(members, target)
    }
  }
  return members
}

func (m MissedMembers) recovered(disk innervfs.FS, members []tspath.PathKey, stop missOrigin) missOrigin {
  if len(members) == 0 || len(m.files)+len(m.directories)+len(m.unresolved)+len(m.packages) == 0 {
    return noMiss
  }
  // With only unresolved paths, a negative package or directory probe
  // can finish the batch without walking any member links (#3375).
  expanded := len(m.files)+len(m.directories) != 0
  if expanded {
    members = m.withAliases(disk, members)
  }
  var result missOrigin
  var checked missProbes[tspath.PathKey]
  var files missProbes[tspath.RootedFilePath]
  var directories missProbes[tspath.RootedDirectoryPath]
  single := len(members) == 1
  for _, member := range members {
    for file, origin := range m.files[member] {
      if origin > result && (single || files.first(file)) && disk.FileExists(file) {
        result = origin
        if result >= stop {
          return result
        }
      }
    }
    if len(m.directories) == 0 {
      continue
    }
    for place := member.Parent(); ; place = place.Parent() {
      paths := m.directories[place]
      if len(paths) != 0 && !single && !checked.first(place) {
        break
      }
      for directory, origin := range paths {
        // A link below its own target can occur twice on one walk.
        if origin > result && directories.first(directory) && disk.DirectoryExists(directory) {
          result = origin
          if result >= stop {
            return result
          }
        }
      }
      if place == place.Parent() {
        break
      }
    }
  }
  var above, changed map[tspath.PathKey]struct{}
  contains := func(target tspath.PathKey) bool {
    if len(members) == 1 || len(m.unresolved) == 1 && len(m.packages) == 0 {
      return slices.ContainsFunc(members, target.ContainsPath)
    }
    if above == nil {
      above = make(map[tspath.PathKey]struct{})
      for _, member := range members {
        indexMissedParents(above, member)
      }
    }
    _, holds := above[target]
    return holds
  }
  reaches := func(directory tspath.RootedDirectoryPath, entry unresolvedDirectory) bool {
    if !expanded {
      members = m.withAliases(disk, members)
      expanded = true
    }
    key := disk.CaseSensitivity().PathKey
    target := tspath.RootedDirectoryPathFromPath(disk.Realpath(directory.AsPath()))
    // A graph can know the original ancestor even when the config must
    // follow a newly returned link to decide its file miss (#3418).
    if entry.whole > result && (contains(key(target.AsPath())) || target != directory && contains(key(directory.AsPath()))) {
      result = entry.whole
      if result >= stop {
        return true
      }
    }
    if len(entry.files) == 0 {
      return false
    }
    if changed == nil {
      changed = make(map[tspath.PathKey]struct{}, len(members))
      for _, member := range members {
        changed[member] = struct{}{}
      }
    }
    for file, origin := range entry.files {
      if origin > result {
        if _, asked := changed[key(target.ResolveFile(file.BaseName()).AsPath())]; asked && disk.FileExists(file) {
          result = origin
          if result >= stop {
            return true
          }
        }
      }
    }
    return false
  }
  for directory, entry := range m.unresolved {
    if entry.strongest > result && disk.DirectoryExists(directory) && reaches(directory, entry) {
      return result
    }
  }
  for root, group := range m.packages {
    if group.strongest <= result || !disk.DirectoryExists(root) {
      continue
    }
    for directory, entry := range group.paths {
      if entry.strongest > result && (directory == root || disk.DirectoryExists(directory)) && reaches(directory, entry) {
        return result
      }
    }
  }
  return result
}
