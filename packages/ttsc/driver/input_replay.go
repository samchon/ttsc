package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "slices"
  "strings"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// InputsAreCurrent reports whether everything this Program was built from still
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
// @evidence contracts/performance.md#efficient-algorithms A moved edited path costs its own predicates. Every other answer is linear in the recorded predicates and inputs, plus their bytes.
// @evidence contracts/performance.md#reuse-equivalent-work A true answer keeps the Program instead of loading an identical one.
// @evidence contracts/performance.md#bound-retention-and-release-resources The fresh observer is dropped when the replay returns.
func (p *Program) InputsAreCurrent(fs vfs.FS, edited ...string) bool {
  if p == nil || p.mapped || p.inputObserver == nil || p.PluginObservationsIncomplete() {
    return false
  }
  // A fresh observer answers in the recorded form, so equality is the proof.
  current := newInputObservationFS(fs)
  for _, name := range edited {
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(name))
    if !ok {
      continue
    }
    recorded, failure := p.inputObserver.predicateProof(filepath.FromSlash(string(path)))
    if failure == "" && !current.replay(path, recorded) {
      return false
    }
  }
  observations, complete := p.CompilerObservations()
  if !complete {
    return false
  }
  for name, recorded := range observations {
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(name))
    if !ok || !current.replay(path, recorded) {
      return false
    }
  }
  hashes, realpaths := p.PluginHostInputHashes(), p.PluginHostInputRealpaths()
  for _, input := range p.PluginHostInputs() {
    if !hostInputIsCurrent(input, hashes, realpaths) {
      return false
    }
  }
  for name, recorded := range p.PluginEnvironmentInputs() {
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

// PreambleReads reports whether path may be a file a source preamble hook read.
// It compares base names, so it can name a file that is not one, and a caller
// then asks PreambleIsCurrent.
//
// @evidence contracts/common.md#principled-implementation The files are the ones the preamble hooks of this Program reported.
// @evidence contracts/common.md#clear-and-simple-design A cheap filter precedes the one comparison with the disk.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The answer only widens what is compared and never decides that an input stands.
// @evidence contracts/common.md#meaningful-documentation The comment states the approximation and the caller's next question.
// @evidence contracts/portability.md#os-neutral-implementation Base names are folded, so no spelling of a directory or a case-insensitive volume hides an input.
// @evidence contracts/performance.md#efficient-algorithms One pass over the reported names without a filesystem call.
// @evidence contracts/performance.md#reuse-equivalent-work An ordinary edit reads no preamble input again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The query acquires and retains nothing.
func (p *Program) PreambleReads(path string) bool {
  if p == nil {
    return false
  }
  base := filepath.Base(path)
  for _, scope := range p.plugins.inputs.preambleScopes() {
    files := map[string]struct{}{}
    scope.copyFilesInto(files)
    for file := range files {
      if strings.EqualFold(filepath.Base(file), base) {
        return true
      }
    }
  }
  return false
}

// PreambleIsCurrent reports whether everything the source preamble hooks read
// still answers as it did. SourcePreamble is computed once, when the Program is
// loaded, so a host that keeps the Program has to load one on false. An input
// without a proof, or a hook that could not observe all of its inputs, is false.
//
// What the checking hooks of a kept Program read does not count, since they run
// again for each answer. The caller must not have applied a mutating
// ProgramPlugin to p.
//
// @evidence contracts/common.md#principled-implementation The recorded content and physical path of each input are compared with the disk as it is now.
// @evidence contracts/common.md#clear-and-simple-design One comparison per input serves this query and InputsAreCurrent.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unproven or incomplete observation answers false, which loads.
// @evidence contracts/common.md#meaningful-documentation The comment states the scope of the answer and what the caller owes.
// @evidence contracts/portability.md#os-neutral-implementation Inputs are hashed from raw bytes and resolved with the platform realpath.
// @evidence contracts/performance.md#efficient-algorithms Linear in the inputs of the preamble hooks and their bytes.
// @evidence contracts/performance.md#reuse-equivalent-work A true answer keeps the Program and its preamble.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The query retains nothing.
func (p *Program) PreambleIsCurrent() bool {
  if p == nil {
    return true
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
  return slices.Clone(inputs.scopes)
}

func (inputs *pluginHostInputs) isCurrent() bool {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  if inputs.observationIncomplete {
    return false
  }
  known := func(observations map[string]pluginHostInputHash) map[string]*string {
    values := map[string]*string{}
    for file, observation := range observations {
      if observation.known {
        values[file] = observation.hash
      }
    }
    return values
  }
  hashes, realpaths := known(inputs.hashes), known(inputs.realpaths)
  for file := range inputs.files {
    if !hostInputIsCurrent(file, hashes, realpaths) {
      return false
    }
  }
  return true
}

func hostInputIsCurrent(input string, hashes, realpaths map[string]*string) bool {
  hash, proven := hashes[input]
  if !proven {
    return false
  }
  content, err := os.ReadFile(input)
  if err != nil {
    if hash == nil {
      return os.IsNotExist(err)
    }
    if stat, statErr := os.Stat(input); statErr != nil || !stat.IsDir() || *hash != observedDirectoryDigest {
      return false
    }
  } else {
    digest := sha256.Sum256(content)
    if hash == nil || *hash != hex.EncodeToString(digest[:]) {
      return false
    }
  }
  realpath, proven := realpaths[input]
  if !proven || realpath == nil {
    return false
  }
  resolved := configevaluations.PhysicalPath(input)
  return resolved != nil && *resolved == filepath.Clean(*realpath)
}
