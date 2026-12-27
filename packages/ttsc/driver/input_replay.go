package driver

import (
  "os"
  "path/filepath"
  "strings"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// InputsAreCurrent checks every recorded input against fs. A false result
// requires a fresh load. The one-argument method satisfies plugin interfaces
// published against 0.41.2 (#3503).
//
// @evidence contracts/common.md#principled-implementation With no hints every input still needs proof.
// @evidence contracts/common.md#clear-and-simple-design InputsAreCurrentAfter owns replay with and without hints.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Both callers require the same compiler and plugin observations.
// @evidence contracts/common.md#meaningful-documentation The result tells a plugin when to reload.
// @evidence contracts/portability.md#os-neutral-implementation Replay uses the supplied filesystem and native plugin paths.
// @evidence contracts/performance.md#efficient-algorithms Replay visits at most all recorded predicates, plugin bytes and environment inputs.
// @evidence contracts/performance.md#reuse-equivalent-work No preliminary replay precedes the shared check.
// @evidence contracts/performance.md#bound-retention-and-release-resources The replay observer expires on return.
func (p *Program) InputsAreCurrent(fs vfs.FS) bool {
  return p.InputsAreCurrentAfter(fs)
}

// InputsAreCurrentAfter reports whether everything this Program was built from still
// answers as it did: each filesystem predicate the compiler asked, each input a
// plugin reported with its digest, and each environment variable a plugin read.
// The compiler predicates are asked of fs, the filesystem a new load would use.
//
// An input without a recorded answer, a conflicting one and a Program a content
// mapper parsed cannot be proven, so the answer is false. A caller may keep the
// Program on true and must load one on false.
//
// edited names absolute paths that are likely to differ. They are asked first,
// so an ordinary edit is refused by its own file and not after a part of the
// project was read again (samchon/ttsc#2773). They never change the answer.
//
// @evidence contracts/common.md#principled-implementation Every recorded compiler predicate is asked again of the filesystem a new load would use, and plugin and environment inputs are compared with their records.
// @evidence contracts/common.md#clear-and-simple-design One replay per kind of input.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unrecorded, conflicting or mapped input answers false, which loads.
// @evidence contracts/common.md#meaningful-documentation The comment states the inputs and the caller's choice.
// @evidence contracts/portability.md#os-neutral-implementation Plugin inputs are hashed from raw bytes and resolved with the platform realpath.
// @evidence contracts/performance.md#efficient-algorithms A moved edited path costs its own predicates. Full replay is linear in the edit names, recorded predicates, plugin inputs and their bytes.
// @evidence contracts/performance.md#reuse-equivalent-work Each normalized edit is asked once, before the remaining predicates. Physical aliases keep their own lexical proofs.
// @evidence contracts/performance.md#bound-retention-and-release-resources The fresh observer and the set of proven edit spellings live only for this replay.
func (p *Program) InputsAreCurrentAfter(fs vfs.FS, edited ...string) bool {
  if p == nil || p.mapped || p.inputObserver == nil || p.PluginObservationsIncomplete() {
    return false
  }
  // A fresh observer answers in the recorded form, so equality is the proof.
  current := newInputObservationFS(fs)
  replayed := map[tspath.RootedPath]struct{}{}
  for _, name := range edited {
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(name))
    if !ok {
      continue
    }
    if _, asked := replayed[path]; asked {
      continue
    }
    recorded, failure := p.inputObserver.predicateProof(filepath.FromSlash(string(path)))
    if failure != "" {
      continue
    }
    if !current.replay(path, recorded) {
      return false
    }
    replayed[path] = struct{}{}
  }
  observations, complete := p.CompilerObservations()
  if !complete {
    return false
  }
  for name, recorded := range observations {
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(name))
    if !ok {
      return false
    }
    if _, asked := replayed[path]; !asked && !current.replay(path, recorded) {
      return false
    }
  }
  hashes, realpaths := p.PluginHostInputHashes(), p.PluginHostInputRealpaths()
  for _, input := range p.PluginHostInputs() {
    if !hostInputIsCurrent(input, hashes, realpaths) {
      return false
    }
  }
  return p.plugins.inputs.environmentIsCurrent()
}

// The first read fixes a variable for all hooks in the generation, even
// when a later transform request supplies a different environment (#3228).
func (inputs *pluginHostInputScopes) environmentIsCurrent() bool {
  if inputs == nil {
    return true
  }
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  for name, recorded := range inputs.environment {
    value, found := os.LookupEnv(name)
    if found != (recorded != nil) || found && value != *recorded {
      return false
    }
  }
  return true
}

// replay asks path each recorded predicate and compares the answers. It asks no
// native predicate, so an observation that holds one differs.
func (fs *inputObservationFS) replay(path tspath.RootedPath, recorded TransformInputObservation) bool {
  if recorded.FileExists != nil || recorded.ReadFile != nil {
    file, ok := tspath.TryRootedFilePathFromAbsolute(string(path))
    if !ok {
      return false
    }
    if recorded.FileExists != nil {
      fs.FileExists(file)
    }
    if recorded.ReadFile != nil {
      fs.ReadFile(file)
    }
  }
  if recorded.DirectoryExists != nil || recorded.AccessibleEntries != nil {
    directory := tspath.RootedDirectoryPathFromPath(path)
    if recorded.DirectoryExists != nil {
      fs.DirectoryExists(directory)
    }
    if recorded.AccessibleEntries != nil {
      fs.GetAccessibleEntries(directory)
    }
  }
  if recorded.Stat != nil {
    fs.Stat(path)
  }
  if recorded.Realpath != nil {
    fs.Realpath(path)
  }
  answer, failure := fs.predicateProof(filepath.FromSlash(string(path)))
  return failure == "" && answer.Equal(recorded)
}

// PreambleReads reports whether an edit may affect a source preamble.
// Ask with an empty path once per batch for changes outside its file list.
// A possible match requires PreambleIsCurrent before keeping the Program.
//
// @evidence contracts/common.md#principled-implementation Reported, intermediate and terminal names select a replay. Missing or contradictory observations always select it.
// @evidence contracts/common.md#clear-and-simple-design The batch check covers the generation environment even when the request names no file.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A possible match asks for actual disk comparisons.
// @evidence contracts/common.md#meaningful-documentation The comment states the batch check and the caller's next question.
// @evidence contracts/portability.md#os-neutral-implementation Native link and junction traversal supplies intermediate names. Base names compare without case. Environment names use the process lookup rules.
// @evidence contracts/performance.md#efficient-algorithms One scan of recorded files and intermediate names per edit. Only missing or redirected paths need a link walk. The batch check also visits recorded variables.
// @evidence contracts/performance.md#reuse-equivalent-work Keep link routes between replays. An unrelated edit reads no preamble content.
// @evidence contracts/performance.md#bound-retention-and-release-resources Intermediate names belong to the scope until another observation, replay or release.
func (p *Program) PreambleReads(path string) bool {
  if p == nil {
    return false
  }
  base := ""
  if path != "" {
    base = filepath.Base(path)
  } else if !p.plugins.inputs.environmentIsCurrent() {
    return true
  }
  for _, scope := range p.plugins.inputs.preambleScopes() {
    if scope.mayRead(base) {
      return true
    }
  }
  return false
}

func (inputs *pluginHostInputs) mayRead(base string) bool {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  if inputs.observationIncomplete {
    return true
  }
  collect := base != "" && inputs.preambleLinks == nil
  links := []string{}
  for file := range inputs.files {
    hash, physical := inputs.hashes[file], inputs.realpaths[file]
    if !hash.known || !physical.known || (hash.hash == nil) != (physical.hash == nil) {
      return true
    }
    if base != "" && (strings.EqualFold(filepath.Base(file), base) ||
      physical.hash != nil && strings.EqualFold(filepath.Base(*physical.hash), base)) {
      return true
    }
    if collect && (physical.hash == nil || file != *physical.hash) {
      configevaluations.VisitPhysicalLocations(file, func(name string) {
        if name != file && (physical.hash == nil || name != *physical.hash) {
          links = append(links, filepath.Base(name))
        }
      })
    }
  }
  if collect {
    inputs.preambleLinks = links
  }
  for _, link := range inputs.preambleLinks {
    if strings.EqualFold(link, base) {
      return true
    }
  }
  return false
}

// PreambleIsCurrent reports whether everything the source preamble hooks read
// still answers as it did. SourcePreamble is computed once, when the Program is
// loaded, so a host that keeps the Program has to load one on false. An input
// without a proof, or a hook that could not observe all of its inputs, is false.
//
// Checking hooks run again for each answer, so their file reads do not count.
// Environment reads belong to the whole generation. The caller must not have
// applied a mutating ProgramPlugin to p.
//
// @evidence contracts/common.md#principled-implementation The generation's environment and each preamble input's content and physical path must match their records.
// @evidence contracts/common.md#clear-and-simple-design One comparison per input serves this query and InputsAreCurrent.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unproven or incomplete observation answers false, which loads.
// @evidence contracts/common.md#meaningful-documentation The comment states the scope of the answer and what the caller owes.
// @evidence contracts/portability.md#os-neutral-implementation Native variable lookup distinguishes unset from empty. Files use raw bytes and platform realpath.
// @evidence contracts/performance.md#efficient-algorithms Linear in the recorded variables, preamble inputs and their bytes.
// @evidence contracts/performance.md#reuse-equivalent-work A true answer keeps the Program and its preamble.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The query retains nothing.
func (p *Program) PreambleIsCurrent() bool {
  if p == nil {
    return true
  }
  if !p.plugins.inputs.environmentIsCurrent() {
    return false
  }
  for _, scope := range p.plugins.inputs.preambleScopes() {
    if !scope.isCurrent() {
      return false
    }
  }
  return true
}

// preambleScopes lists what the source preamble hooks reported. A kept Program
// runs no other hook of that lifetime.
func (inputs *pluginHostInputScopes) preambleScopes() []*pluginHostInputs {
  if inputs == nil {
    return nil
  }
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  // Program scopes are append-only. A reader borrows the prefix present now.
  return inputs.scopes[:len(inputs.scopes):len(inputs.scopes)]
}

func (inputs *pluginHostInputs) isCurrent() bool {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  // A different chain can deliver the same target and bytes (#3228).
  inputs.preambleLinks = nil
  if inputs.observationIncomplete {
    return false
  }
  for file := range inputs.files {
    hash, physical := inputs.hashes[file], inputs.realpaths[file]
    if !hash.known || !physical.known || !configevaluations.HostInputMatches(file, hash.hash, physical.hash) {
      return false
    }
  }
  return true
}

func hostInputIsCurrent(input string, hashes, realpaths map[string]*string) bool {
  hash, proven := hashes[input]
  realpath, resolved := realpaths[input]
  return proven && resolved && configevaluations.HostInputMatches(input, hash, realpath)
}
