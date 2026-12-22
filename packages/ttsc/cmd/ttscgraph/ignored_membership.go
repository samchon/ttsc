package main

import (
  "maps"
  "slices"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// ignoredMembership is what Git last answered about a session's sources, with
// the metadata of the files that decided it. No compiler input stands for
// those files, so without them an unchanged request would keep the flags of an
// older .gitignore (samchon/ttsc#2352).
type ignoredMembership struct {
  // files holds each source asked about and whether Git ignores it.
  files map[string]bool

  // rules is the metadata each deciding file had before Git was asked.
  rules map[string]diskMetadata

  // ask is graph.GitIgnoredPaths, replaceable by tests.
  ask func([]string) map[string]bool
}

// answer asks Git about the sources of a graph being published. A full
// projection replaces what is known; a partial one adds its own sources.
func (m *ignoredMembership) answer(built *graph.Graph, full bool) map[string]bool {
  if full || m.files == nil {
    m.files = map[string]bool{}
    m.rules = map[string]diskMetadata{}
  }
  sources := graph.PhysicalSources(built)
  unknown := []string{}
  for _, path := range graph.GitIgnoreInputs(sources) {
    // A rule file known already keeps its older metadata: the other sources
    // were judged by it, so a move since then must still be found.
    if _, known := m.rules[path]; !known {
      unknown = append(unknown, path)
    }
  }
  maps.Copy(m.rules, readDiskMetadataOf(unknown))
  ignored := m.query(sources)
  for _, source := range sources {
    m.files[source] = ignored[source]
  }
  return ignored
}

// moved reports whether the current rules judge a known source differently.
// Git is asked only when a deciding file is no longer the object it was, or
// was written too recently for its metadata to prove that.
func (m *ignoredMembership) moved(disk *diskWitness) bool {
  if len(m.files) == 0 {
    return false
  }
  rules := readDiskMetadataOf(slices.Collect(maps.Keys(m.rules)))
  current := true
  for path, metadata := range rules {
    if metadata != m.rules[path] || metadata.status == diskUnknown ||
      metadata.status == diskFile && (disk == nil || !disk.separable(metadata)) {
      current = false
      break
    }
  }
  if current {
    return false
  }
  ignored := m.query(slices.Sorted(maps.Keys(m.files)))
  for source, known := range m.files {
    if ignored[source] != known {
      return true
    }
  }
  m.rules = rules
  return false
}

func (m *ignoredMembership) query(sources []string) map[string]bool {
  if m.ask != nil {
    return m.ask(sources)
  }
  return graph.GitIgnoredPaths(sources)
}

func readDiskMetadataOf(paths []string) map[string]diskMetadata {
  results := make([]diskMetadata, len(paths))
  forEachConcurrently(len(paths), func(index int) {
    results[index] = readDiskMetadata(paths[index])
  })
  metadata := make(map[string]diskMetadata, len(paths))
  for index, path := range paths {
    metadata[path] = results[index]
  }
  return metadata
}

// invalidateIgnored records that the next projection must be a full one when
// the ignore rules moved a known source. The Program is reused, as for a
// replaced artifact set, because no compiler input moved.
func (s *graphSession) invalidateIgnored() {
  if s.pending != nil && s.pending.full {
    return
  }
  if s.ignored.moved(s.disk) {
    s.pending = &graphChange{mode: serveModeRebuild, full: true}
  }
}
