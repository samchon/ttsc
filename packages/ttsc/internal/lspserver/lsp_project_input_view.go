package lspserver

import (
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// projectInputView matches the URIs of one watched-file batch against the
// inputs that were declared when the batch arrived. Its methods are those of
// NativePluginSource, which answers a single URI through a view of its own.
//
// A batch can report thousands of files, and each declared path costs native
// queries: a realpath, and on Windows a handle per ancestor directory. The view
// asks each such question once (samchon/ttsc#2327). It belongs to the goroutine
// that handles the batch and ends with it, so the next batch observes the
// filesystem anew.
type projectInputView struct {
  snapshot  LSPProjectInputSnapshot
  selection pluginSelectionInputs
  owners    []projectInputOwner
  probes    *projectInputProbes
}

// projectInputOwner is one contributor's key and the inputs it declared.
type projectInputOwner struct {
  key      string
  snapshot LSPProjectInputSnapshot
}

// projectInputView borrows the published generation. Writers replace snapshots
// and never edit a published one.
func (s *NativePluginSource) projectInputView() *projectInputView {
  view := &projectInputView{probes: newProjectInputProbes()}
  s.projectInputsMu.RLock()
  defer s.projectInputsMu.RUnlock()
  view.snapshot, view.selection = s.projectInputs, s.selection
  for _, plugin := range selectPluginTransports(s.plugins, nil, s.projectContextJSON) {
    key := pluginKey(plugin, s.projectContextJSON)
    if record, ok := s.pluginProjectInputs[key]; ok {
      view.owners = append(view.owners, projectInputOwner{key, record.snapshot})
    }
  }
  return view
}

// ProjectInputMatchesURI is NativePluginSource.ProjectInputMatchesURI.
func (view *projectInputView) ProjectInputMatchesURI(uri string) bool {
  location, err := pathidentity.FromURI(uri)
  return err == nil && view.probes.snapshotMatches(view.snapshot, location)
}

// ProjectInputOwnersForURI is NativePluginSource.ProjectInputOwnersForURI.
func (view *projectInputView) ProjectInputOwnersForURI(uri string) []string {
  location, err := pathidentity.FromURI(uri)
  if err != nil {
    return nil
  }
  owners := []string{}
  for _, owner := range view.owners {
    if view.probes.snapshotMatches(owner.snapshot, location) {
      owners = append(owners, owner.key)
    }
  }
  return owners
}

// ProjectInputReloadMatchesChange is
// NativePluginSource.ProjectInputReloadMatchesChange.
func (view *projectInputView) ProjectInputReloadMatchesChange(uri string, _ *int) bool {
  location, err := pathidentity.FromURI(uri)
  if err != nil {
    return false
  }
  snapshot, probes := view.snapshot, view.probes
  // What the plugin selection was loaded from is a reload input too.
  if view.selection.matchesChange(probes, location) {
    return true
  }
  candidate := probes.realPath(location)
  candidateEntry := probes.realEntryPath(location)
  candidateKey := probes.pathKey(candidate)
  candidateEntryKey := probes.pathKey(candidateEntry)
  if snapshot.links[candidateEntryKey].reload {
    return true
  }
  for _, file := range snapshot.ReloadFiles {
    // The candidate is resolved physically, so the declaration has to be too;
    // a Windows short component or a symlinked ancestor otherwise never matches.
    fileKey := probes.pathKey(probes.realPath(file))
    if fileKey == candidateKey || fileKey == candidateEntryKey {
      return true
    }
  }
  matched := false
  for _, directory := range snapshot.ReloadDirectories {
    if probes.pathKey(probes.realEntryPath(directory)) == candidateEntryKey {
      return true
    }
    if !probes.containsImmediate(directory, candidateEntry) {
      continue
    }
    // The identity comparison is against a physically resolved candidate and
    // has to resolve too, or a directory recreated with identical topology
    // under an aliased spelling would fall through to the digest compare and
    // report no change at all.
    if probes.pathKey(probes.realPath(directory)) == candidateEntryKey {
      return true
    }
    // A glob root appearing immediately inside a resolution directory is a
    // data-population transition, not a plugin-selection transition. The data
    // watcher already reports it and invalidates the Program in the resident
    // process. Only a root strictly below this directory can explain away its
    // digest delta; a glob rooted on or above the directory cannot.
    if probes.globExemptsReloadEntry(snapshot, directory, candidate) {
      continue
    }
    // The digest map is keyed by the declared spelling.
    key := probes.pathKey(directory)
    if probes.directoryDigest(directory, snapshot.ReloadDirectoryEntries[key]) != snapshot.ReloadDirectoryDigests[key] {
      matched = true
    }
  }
  return matched
}

// projectInputProbes asks the filesystem each question once and keeps the
// answer for as long as its owner keeps the value. It is not safe for
// concurrent use.
type projectInputProbes struct {
  reals    map[string]string
  keys     map[string]string
  subjects map[string]projectInputGlobSubject
  digests  map[string]string
  // directories holds whether a plugin selection directory is current.
  directories map[*pluginSelectionDirectory]bool
  // asked counts the questions that reached the filesystem.
  asked int
}

// projectInputGlobSubject is a pattern or a candidate as glob matching compares
// it: the resolved path's volume and segments, with the case policy of the
// directory that holds each segment. A nil policy is case sensitive.
type projectInputGlobSubject struct {
  found         bool
  volume        string
  segments      []string
  caseSensitive []bool
}

func newProjectInputProbes() *projectInputProbes {
  return &projectInputProbes{
    reals:       map[string]string{},
    keys:        map[string]string{},
    subjects:    map[string]projectInputGlobSubject{},
    digests:     map[string]string{},
    directories: map[*pluginSelectionDirectory]bool{},
  }
}

// probeOnce returns the held answer for key, or asks for it.
func probeOnce[K comparable, V any](probes *projectInputProbes, held map[K]V, key K, ask func() V) V {
  if answer, ok := held[key]; ok {
    return answer
  }
  probes.asked++
  answer := ask()
  held[key] = answer
  return answer
}

// realPath is realProjectInputPath.
func (probes *projectInputProbes) realPath(location string) string {
  return probeOnce(probes, probes.reals, location, func() string { return realProjectInputPath(location) })
}

// realEntryPath is realProjectInputEntryPath. Entries of one directory share
// its answer.
func (probes *projectInputProbes) realEntryPath(location string) string {
  directory, name := splitProjectInputEntryPath(location)
  return filepath.Join(probes.realPath(directory), name)
}

// pathKey is projectInputPathKey.
func (probes *projectInputProbes) pathKey(location string) string {
  return probeOnce(probes, probes.keys, location, func() string { return projectInputPathKey(location) })
}

// directoryDigest is projectInputReloadDirectoryDigest. A view counts the same
// entries of a directory each time.
func (probes *projectInputProbes) directoryDigest(directory string, names []string) string {
  return probeOnce(probes, probes.digests, directory, func() string { return projectInputReloadDirectoryDigest(directory, names) })
}

// snapshotMatches compares each declaration and candidate in one filesystem
// identity domain.
//
// An editor URI may use a Windows short component or a symlinked ancestor such
// as macOS `/var`. Exact files resolve both spellings physically. Glob matching
// additionally retains the candidate path so Windows can apply the semantics
// of the directory that owns each matched segment.
func (probes *projectInputProbes) snapshotMatches(snapshot LSPProjectInputSnapshot, candidate string) bool {
  if len(snapshot.links) != 0 {
    if snapshot.links[probes.pathKey(probes.realEntryPath(candidate))].data {
      return true
    }
  }
  if len(snapshot.Files) != 0 {
    candidateKey := probes.pathKey(probes.realPath(candidate))
    for _, file := range snapshot.Files {
      if probes.pathKey(probes.realPath(file)) == candidateKey {
        return true
      }
    }
  }
  for _, pattern := range snapshot.Globs {
    if probes.globMatches(pattern, candidate) {
      return true
    }
  }
  return false
}

func (probes *projectInputProbes) globMatches(pattern, candidate string) bool {
  subject := func(location string) projectInputGlobSubject {
    return probeOnce(probes, probes.subjects, location, func() projectInputGlobSubject { return newProjectInputGlobSubject(location) })
  }
  left, right := subject(pattern), subject(candidate)
  return left.found && right.found && left.volume == right.volume &&
    matchProjectInputGlob(left.segments, right.segments, right.caseSensitive)
}

// containsImmediate reports whether candidate, resolved already, is directory
// or an entry directly inside it. The declared directory is resolved as well,
// since a lexical one never matches under a Windows short component or a
// symlinked ancestor.
func (probes *projectInputProbes) containsImmediate(directory, candidate string) bool {
  relative, within := probes.relative(probes.realPath(directory), candidate)
  return within && !strings.Contains(relative, "/")
}

func (probes *projectInputProbes) globExemptsReloadEntry(snapshot LSPProjectInputSnapshot, directory, candidate string) bool {
  resolvedDirectory := probes.realPath(directory)
  directoryKey := probes.pathKey(resolvedDirectory)
  for _, pattern := range snapshot.Globs {
    globRoot, _ := projectInputGlobRelativePattern(pattern)
    resolvedGlobRoot := probes.realPath(globRoot)
    if probes.pathKey(resolvedGlobRoot) == directoryKey {
      continue
    }
    if _, inside := probes.relative(resolvedDirectory, resolvedGlobRoot); !inside {
      continue
    }
    if _, inside := probes.relative(resolvedGlobRoot, candidate); inside {
      return true
    }
  }
  return false
}

// relative returns candidate's path below directory by path key.
func (probes *projectInputProbes) relative(directory, candidate string) (string, bool) {
  root := strings.TrimRight(probes.pathKey(directory), "/")
  location := strings.TrimRight(probes.pathKey(candidate), "/")
  if root == location {
    return "", true
  }
  return strings.CutPrefix(location, root+"/")
}
