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

// MissedLookupRecorder is a disk that remembers each file and directory it was
// asked for and did not have. A host puts it below the cache that a Program is
// built through, so each path is asked once and a hit costs nothing.
//
// @evidence contracts/common.md#principled-implementation The compiler decides every import by the existence answers of its filesystem, so the failed ones are all that a returning file can change.
// @evidence contracts/common.md#clear-and-simple-design The recorder changes no answer and embeds the disk for everything else.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is derived from an import's text or a file's name.
// @evidence contracts/common.md#meaningful-documentation The prose states what is remembered and where the recorder belongs.
// @evidence contracts/portability.md#os-neutral-implementation Paths keep the spelling the compiler asked with, and the disk decides existence.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds state; its methods state their costs.
// @evidence contracts/performance.md#reuse-equivalent-work The answers of the load itself serve every later question about a rewritten file.
// @evidence contracts/performance.md#bound-retention-and-release-resources The lists hold one path per failed question of one load, until Settle hands them over.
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

// Settle returns what was missed so far and remembers nothing from now on. A
// host calls it when its Program is built.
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

// MissedLookups are the paths a load asked for and did not find.
//
// @evidence contracts/common.md#principled-implementation Files and directories are kept apart, since a path that is no directory can be a file that was found.
// @evidence contracts/common.md#clear-and-simple-design Two lists.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The record executes nothing.
// @evidence contracts/common.md#meaningful-documentation The prose states what the lists hold.
// @evidence contracts/portability.md#os-neutral-implementation Paths are the compiler's own rooted paths.
// @evidenceExclude contracts/performance.md#efficient-algorithms The record chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record coordinates no reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns both lists.
type MissedLookups struct {
  Files       []tspath.RootedFilePath
  Directories []tspath.RootedDirectoryPath
}

// MissedMembers knows the files of one Program that its own resolutions looked
// for and did not find. Such a file was gone for a moment while the Program was
// built, and was read before or after. Its text is that of the disk, and what
// the Program says about its importers is still outdated (samchon/ttsc#2884).
// The zero value knows none.
//
// @evidence contracts/common.md#principled-implementation A member that a lookup missed is the only member whose return can change a resolution of the Program.
// @evidence contracts/common.md#clear-and-simple-design Three fields hold the lookups that concern a member; Has asks the disk about them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every way an import can miss a file ends in a failed lookup, so none is listed by its kind.
// @evidence contracts/common.md#meaningful-documentation The prose states how such a member comes about and why it matters.
// @evidence contracts/portability.md#os-neutral-implementation Members are the compiler's own path keys.
// @evidenceExclude contracts/performance.md#efficient-algorithms MissedLookups.Members and Has state their costs.
// @evidence contracts/performance.md#reuse-equivalent-work One pass after a load serves every question until the next one.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each distinct missed spelling for a member, ancestor or absent package is retained once until the next load.
type MissedMembers struct {
  // Several directory links can lead to one member or ancestor. Their original
  // lookup paths can start resolving independently (samchon/ttsc#3103).
  files       map[tspath.PathKey]map[tspath.RootedFilePath]struct{}
  directories map[tspath.PathKey]map[tspath.RootedDirectoryPath]struct{}
  // packages are the package directories that did not exist. Each can be a link
  // whose target was gone, and then only the files of the target are told of. A
  // link or a node_modules directory that was gone itself is told of by its own
  // path, which is no member, and a host loads for that anyway.
  packages map[tspath.RootedDirectoryPath]struct{}
}

func rememberMiss[T comparable](index map[tspath.PathKey]map[T]struct{}, key tspath.PathKey, path T) {
  paths := index[key]
  if paths == nil {
    paths = make(map[T]struct{})
    index[key] = paths
  }
  paths[path] = struct{}{}
}

// Members selects the lookups that concern a file of program, the Program they
// were missed for. The disk follows directory links, including those outside
// packages and those below the package root (#3229).
//
// @evidence contracts/common.md#principled-implementation A directory link preserves a file's basename. A directory itself can have any alias. Match the resolved directory against the member or its ancestors and keep the original spelling for Has.
// @evidence contracts/common.md#clear-and-simple-design One member index and one directory resolution cache serve both kinds of miss.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The disk decides the target. When a missing directory cannot be resolved, a known package link still identifies a candidate for a fresh probe.
// @evidence contracts/common.md#meaningful-documentation The prose names both inputs.
// @evidence contracts/portability.md#os-neutral-implementation The Program's case policy makes the keys and the disk resolves the links.
// @evidence contracts/performance.md#efficient-algorithms Visit each member, distinct ancestor and lookup. Resolve each distinct missed directory, candidate file parent and containing package at most once. Unrelated file names need no probes.
// @evidence contracts/performance.md#reuse-equivalent-work Sibling paths and repeated misses share each directory answer for this load only.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only lookups that concern a member outlive the call.
func (m MissedLookups) Members(program *Program, disk innervfs.FS) MissedMembers {
  if len(m.Files)+len(m.Directories) == 0 {
    return MissedMembers{}
  }
  above := map[tspath.PathKey]struct{}{}
  fileNames := map[string]struct{}{}
  for _, file := range program.GetSourceFiles() {
    if len(m.Files) != 0 {
      fileNames[file.PathKey().BaseName()] = struct{}{}
    }
    if len(m.Directories) == 0 {
      continue
    }
    for directory := file.PathKey().Parent(); ; directory = directory.Parent() {
      if _, seen := above[directory]; seen {
        break
      }
      above[directory] = struct{}{}
    }
  }
  key := program.CaseSensitivity().PathKey
  found := MissedMembers{
    files:       make(map[tspath.PathKey]map[tspath.RootedFilePath]struct{}),
    directories: make(map[tspath.PathKey]map[tspath.RootedDirectoryPath]struct{}),
    packages:    make(map[tspath.RootedDirectoryPath]struct{}),
  }
  // Cache by spelling. Different aliases of one target can move independently.
  links := map[tspath.RootedDirectoryPath]tspath.RootedDirectoryPath{}
  follow := func(directory tspath.RootedDirectoryPath) tspath.RootedDirectoryPath {
    if target, known := links[directory]; known {
      return target
    }
    root := module.NodeModulePackageRootForDirectory(directory)
    if root != "" {
      if _, known := links[root]; !known {
        if disk.DirectoryExists(root) {
          links[root] = tspath.RootedDirectoryPathFromPath(disk.Realpath(root.AsPath()))
        } else {
          found.packages[root] = struct{}{}
          links[root] = ""
        }
      }
      if root == directory || links[root] == "" {
        return links[root]
      }
    }
    target := tspath.RootedDirectoryPathFromPath(disk.Realpath(directory.AsPath()))
    // Realpath can return its input while the directory is still absent.
    // Recover the spelling under a linked package in that case.
    if target == directory && root != "" && links[root] != root {
      target = links[root].ResolveDirectory(strings.TrimPrefix(directory.AsString(), root.AsString()+"/"))
    }
    links[directory] = target
    return target
  }
  for _, file := range m.Files {
    member := key(file.AsPath())
    if program.GetSourceFileByPath(member) != nil {
      rememberMiss(found.files, member, file)
      continue
    }
    if _, named := fileNames[member.BaseName()]; !named {
      continue
    }
    directory := file.Directory()
    parent := follow(directory)
    if parent == "" || parent == directory {
      continue
    }
    member = key(parent.ResolveFile(file.BaseName()).AsPath())
    if program.GetSourceFileByPath(member) != nil {
      rememberMiss(found.files, member, file)
    }
  }
  for _, directory := range m.Directories {
    if module.NodeModulePackageRootForDirectory(directory) == directory {
      found.packages[directory] = struct{}{}
      continue
    }
    place := key(directory.AsPath())
    if _, holds := above[place]; holds {
      rememberMiss(found.directories, place, directory)
    } else if target := follow(directory); target != "" && target != directory {
      place = key(target.AsPath())
      if _, holds := above[place]; holds {
        rememberMiss(found.directories, place, directory)
      }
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
// @evidence contracts/common.md#clear-and-simple-design The files, the directories above them and the packages are asked in turn.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No time and no equal text stands for the answer.
// @evidence contracts/common.md#meaningful-documentation The prose states the result, what the disk must be and who asks for several members.
// @evidence contracts/portability.md#os-neutral-implementation The disk decides existence, case and links.
// @evidence contracts/performance.md#efficient-algorithms Check each member's spellings and, only with directory misses, walk its ancestors. Each absent package costs one probe and, if present, a containment check against the members.
// @evidence contracts/performance.md#reuse-equivalent-work Siblings share the probes for each missed ancestor within this call. Later batches ask the disk again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question retains nothing.
func (m MissedMembers) Has(disk innervfs.FS, members ...tspath.PathKey) bool {
  if len(members) == 0 {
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
  for directory := range m.packages {
    if disk.DirectoryExists(directory) && slices.ContainsFunc(members, disk.CaseSensitivity().PathKey(disk.Realpath(directory.AsPath())).ContainsPath) {
      return true
    }
  }
  return false
}
