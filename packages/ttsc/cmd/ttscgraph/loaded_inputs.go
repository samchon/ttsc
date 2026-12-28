package main

import (
  "crypto/sha256"
  "encoding/hex"
  "maps"
  "path/filepath"
  "slices"
  "strings"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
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
  // paths is the spelling the compiler asked under, by the key of answers.
  paths map[string]string
}

// newLoadedInputs reads the answers program holds. It precedes the replay of
// the program's resolutions, which merges its own newer answers into them.
func newLoadedInputs(program *driver.Program) *loadedInputs {
  observations, _ := program.CompilerObservations()
  loaded := &loadedInputs{
    fs:              driver.DefaultFS(),
    caseSensitivity: shimvfs.CaseSensitivityOf(program.FS),
    answers:         make(map[string]driver.TransformInputObservation, len(observations)),
    paths:           make(map[string]string, len(observations)),
  }
  for path, observation := range observations {
    key := loaded.key(path)
    loaded.answers[key], loaded.paths[key] = observation, path
  }
  return loaded
}

func (l *loadedInputs) key(path string) string {
  return pathidentity.CompilerKey(path, l.caseSensitivity)
}

// configQuestions lists the JSON files and directories the load asked about
// that neither known nor sources hold. The config parse is what asks them: a
// config extended through a package is found through directories and manifests
// that no replayed resolution of the Program visits (samchon/ttsc#2328).
func (l *loadedInputs) configQuestions(known []auxiliaryInput, sources map[string][sha256.Size]byte) []auxiliaryInput {
  owned := make(map[string]struct{}, len(known)+len(sources))
  for _, input := range known {
    owned[l.key(input.path)] = struct{}{}
  }
  for source := range sources {
    owned[l.key(source)] = struct{}{}
  }
  questions := []auxiliaryInput{}
  for key, answer := range l.answers {
    if _, exists := owned[key]; exists || !filepath.IsAbs(l.paths[key]) {
      continue
    }
    if answer.DirectoryExists != nil || strings.EqualFold(filepath.Ext(key), ".json") {
      questions = append(questions, auxiliaryInput{path: l.paths[key]})
    }
  }
  return questions
}

// hash is the content hash of path to compare later requests with: captured,
// unless the compiler read other text, whose hash no longer matches the disk.
func (l *loadedInputs) hash(path string, captured [sha256.Size]byte) [sha256.Size]byte {
  answer := l.answers[l.key(path)].ReadFile
  file, ok := shimtspath.TryRootedFilePathFromAbsolute(shimtspath.NormalizePath(path))
  if answer == nil || !answer.OK || !ok || l.readsAs(file, captured, *answer) {
    return captured
  }
  // An answer whose hash cannot be told matches nothing on the disk either.
  var loaded [sha256.Size]byte
  _, _ = hex.Decode(loaded[:], []byte(answer.Hash))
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
    now := inputledger.ObserveListing(l.fs.GetAccessibleEntries(directory))
    if !slices.Equal(now.AccessibleEntries.Files, answer.AccessibleEntries.Files) ||
      !slices.Equal(now.AccessibleEntries.Directories, answer.AccessibleEntries.Directories) {
      return true
    }
    // An answer without links says nothing about them. A directory that became
    // a link keeps its name but moves what the compiler visits (#4007).
    if answer.DirectoryLinks != nil && !slices.Equal(now.DirectoryLinks, answer.DirectoryLinks) {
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
