package main

import (
  "crypto/sha256"
  "encoding/hex"
  "maps"
  "path/filepath"
  "slices"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// loadedInputs holds the filesystem answers one Program was built from, to
// tell whether the disk still gave them when the session captured its state.
//
// The capture follows the load, so what it reads can be newer than what the
// compiler saw. Recording the newer state as seen would confirm the older
// graph on every later request (samchon/ttsc#2303).
//
// A contradiction is reported only after the same question, asked of a fresh
// compiler filesystem, got another answer. The recorded and the captured form
// differ in ways that are no change, such as a decoded byte order mark, and
// reporting one of those would reload the project on every request.
type loadedInputs struct {
  fs              shimvfs.FS
  caseSensitivity shimtspath.CaseSensitivity
  answers         map[string]driver.TransformInputObservation
}

// newLoadedInputs reads the answers program holds. It precedes the replay of
// the program's resolutions, which merges its own newer answers into them.
func newLoadedInputs(program *driver.Program) *loadedInputs {
  observations, _ := program.CompilerObservations()
  loaded := &loadedInputs{
    fs:              driver.DefaultFS(),
    caseSensitivity: shimvfs.CaseSensitivityOf(program.FS),
    answers:         make(map[string]driver.TransformInputObservation, len(observations)),
  }
  for path, observation := range observations {
    loaded.answers[loaded.key(path)] = observation
  }
  return loaded
}

func (l *loadedInputs) key(path string) string {
  return shimtspath.Canonicalize(l.caseSensitivity, shimtspath.NormalizePath(path))
}

// hash is the content hash of path to compare later requests with: captured,
// unless the compiler read other text, whose hash no longer matches the disk.
func (l *loadedInputs) hash(path string, captured [sha256.Size]byte) [sha256.Size]byte {
  answer, observed := l.answers[l.key(path)]
  if !observed || answer.ReadFile == nil || !answer.ReadFile.OK {
    return captured
  }
  file, ok := shimtspath.TryRootedFilePathFromAbsolute(shimtspath.NormalizePath(path))
  if !ok || l.readsAs(file, captured, *answer.ReadFile) {
    return captured
  }
  var loaded [sha256.Size]byte
  if _, err := hex.Decode(loaded[:], []byte(answer.ReadFile.Hash)); err != nil {
    return captured
  }
  return loaded
}

// supersede marks the states that contradict an answer the compiler got.
func (l *loadedInputs) supersede(states map[string]diskState) {
  paths := slices.Collect(maps.Keys(states))
  contradicted := make([]bool, len(paths))
  forEachConcurrently(len(paths), func(index int) {
    contradicted[index] = l.contradicts(paths[index], states[paths[index]])
  })
  for index, path := range paths {
    if contradicted[index] {
      state := states[path]
      state.Superseded = true
      states[path] = state
    }
  }
}

// contradicts asks path the questions whose answers state stands for. A path
// the compiler never asked about cannot contradict it, and most candidates
// were missing at both times.
func (l *loadedInputs) contradicts(path string, state diskState) bool {
  answer, observed := l.answers[l.key(path)]
  if !observed || !state.Exists && !foundAtLoad(answer) {
    return false
  }
  rooted, ok := shimtspath.TryRootedPathFromAbsolute(shimtspath.NormalizePath(path))
  if !ok {
    return false
  }
  if file, ok := shimtspath.TryRootedFilePathFromAbsolute(string(rooted)); ok {
    if answer.FileExists != nil && l.fs.FileExists(file) != *answer.FileExists {
      return true
    }
    if answer.ReadFile != nil && !state.IdentityOnly && !l.readsAs(file, state.Hash, *answer.ReadFile) {
      return true
    }
  }
  directory := shimtspath.RootedDirectoryPathFromPath(rooted)
  if answer.DirectoryExists != nil && l.fs.DirectoryExists(directory) != *answer.DirectoryExists {
    return true
  }
  if answer.AccessibleEntries != nil && state.DirectoryEntries {
    entries := l.fs.GetAccessibleEntries(directory)
    if !slices.Equal(entries.Files, answer.AccessibleEntries.Files) ||
      !slices.Equal(entries.Directories, answer.AccessibleEntries.Directories) {
      return true
    }
  }
  return answer.Realpath != nil && answer.Realpath.OK && answer.Realpath.Path != state.Realpath &&
    answer.Realpath.Path != filepath.Clean(string(l.fs.Realpath(rooted)))
}

// readsAs reports whether file still gives the compiler the text it read.
// captured is the hash of the raw bytes, which settles every file that needs
// no decoding without another read.
func (l *loadedInputs) readsAs(file shimtspath.RootedFilePath, captured [sha256.Size]byte, answer driver.TransformInputReadObservation) bool {
  if answer.OK && answer.Hash == hex.EncodeToString(captured[:]) {
    return true
  }
  text, ok := l.fs.ReadFile(file)
  if !ok || !answer.OK {
    return ok == answer.OK
  }
  current := sha256.Sum256([]byte(text))
  return answer.Hash == hex.EncodeToString(current[:])
}

// foundAtLoad reports whether any question about a path found something.
func foundAtLoad(answer driver.TransformInputObservation) bool {
  return answer.FileExists != nil && *answer.FileExists ||
    answer.DirectoryExists != nil && *answer.DirectoryExists ||
    answer.ReadFile != nil && answer.ReadFile.OK ||
    answer.AccessibleEntries != nil && len(answer.AccessibleEntries.Files)+len(answer.AccessibleEntries.Directories) != 0
}
