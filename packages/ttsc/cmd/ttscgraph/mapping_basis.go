package main

import (
  "os"
  "path/filepath"
  "time"
)

// mappingBasis is what the session knew of the files its content mappers read
// before the compiler asked them.
//
// The compiler records no answer for such a file, since the mapper reads it in
// a process of its own. A state captured after the load can therefore be newer
// than what the mapper saw, and recording it as seen would confirm the older
// graph on every later request (samchon/ttsc#2303). A file stands only when it
// did not move since before the load; any other makes the next request reload.
// The files of that reload are known by then, so it is the last one, whatever
// stamps the filesystem gives.
type mappingBasis struct {
  // started precedes the load by more than any filesystem's tick. It stands in
  // for the reference of a link's device that has none.
  started int64

  // references are the clock references that precede the load.
  references map[uint64]int64

  // known holds the inputs of the previous Program.
  known map[string]mappingInput
}

type mappingInput struct {
  state    diskState
  metadata diskMetadata
}

// beginMapping takes the basis of the load or edit that follows. baseline holds
// the states the resident Program was built from when an edit starts from it:
// its mappers stay open, and one may still use what it read when it opened the
// project.
func (s *graphSession) beginMapping(baseline map[string]diskState) {
  if s.disk == nil {
    s.disk = newDiskWitness(s.cwd)
  }
  if s.disk.references == nil {
    s.disk.begin()
  }
  s.mapping = mappingBasis{
    started:    diskTime(time.Now().Add(-2 * time.Second)),
    references: s.disk.references,
    known:      map[string]mappingInput{},
  }
  if s.compiler == nil {
    return
  }
  // A Program that cannot name its inputs leaves them unknown.
  paths, _ := s.compiler.Program().ContentMapperDependencies()
  for _, path := range paths {
    // The metadata comes first, so a change between the two readings counts.
    metadata := s.disk.metadata(path)
    state, tracked := baseline[path]
    if !tracked {
      input := auxiliaryInput{path: path, directoryEntries: s.auxStates[path].DirectoryEntries}
      state = captureDiskStates(s.disk, []auxiliaryInput{input})[path]
    }
    s.mapping.known[path] = mappingInput{state: state, metadata: metadata}
  }
}

// supersede marks the captured states of mapper inputs that may have moved
// after a mapper read them.
func (m mappingBasis) supersede(disk *diskWitness, paths []string, states map[string]diskState) {
  for _, path := range paths {
    if state, captured := states[path]; captured && !m.stands(disk, path, state) {
      state.Superseded = true
      states[path] = state
    }
  }
}

// stands reports whether the mapper cannot have read another path than state.
func (m mappingBasis) stands(disk *diskWitness, path string, state diskState) bool {
  metadata := disk.metadata(path)
  if before, known := m.known[path]; known && before.state.DirectoryEntries == state.DirectoryEntries {
    return before.state == state && (metadata.status != diskFile || before.metadata == metadata)
  }
  // Creating or removing an entry writes the directory that holds it.
  holder := path
  for metadata.status == diskMissing && filepath.Dir(holder) != holder {
    holder = filepath.Dir(holder)
    metadata = disk.metadata(holder)
  }
  reference, ok := m.references[metadata.device]
  if !ok || metadata.status != diskFile && metadata.status != diskDirectory || !metadata.precedes(reference) {
    return false
  }
  // The metadata is that of the file a link leads to. A link replaced during
  // the load can lead to an old one.
  for current := path; ; current = filepath.Dir(current) {
    info, err := os.Lstat(current)
    if err == nil && info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
      link := disk.linkMetadata(current)
      reference, ok := m.references[link.device]
      if !ok {
        // macOS keeps the link /var on another device than what it leads to.
        reference = m.started
      }
      if link.status == diskUnknown || link.status == diskMissing || !link.precedes(reference) {
        return false
      }
    }
    if filepath.Dir(current) == current {
      return true
    }
  }
}
