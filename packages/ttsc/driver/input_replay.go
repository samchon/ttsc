package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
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
// @evidence contracts/common.md#principled-implementation Every recorded compiler predicate is asked again of the filesystem a new load would use, and plugin and environment inputs are compared with their records.
// @evidence contracts/common.md#clear-and-simple-design One replay per kind of input.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unrecorded, conflicting or mapped input answers false, which loads.
// @evidence contracts/common.md#meaningful-documentation The comment states the inputs and the caller's choice.
// @evidence contracts/portability.md#os-neutral-implementation Plugin inputs are hashed from raw bytes and resolved with the platform realpath.
// @evidence contracts/performance.md#efficient-algorithms Linear in the recorded predicates and inputs, plus their bytes.
// @evidence contracts/performance.md#reuse-equivalent-work A true answer keeps the Program instead of loading an identical one.
// @evidence contracts/performance.md#bound-retention-and-release-resources The fresh observer is dropped when the replay returns.
func (p *Program) InputsAreCurrent(fs vfs.FS) bool {
  if p == nil || p.mapped || p.inputObserver == nil || p.PluginObservationsIncomplete() {
    return false
  }
  observations, complete := p.CompilerObservations()
  if !complete {
    return false
  }
  // A fresh observer answers in the recorded form, so equality is the proof.
  current := newInputObservationFS(fs)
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

// replay asks path each recorded predicate and compares the answers.
func (fs *inputObservationFS) replay(path tspath.RootedPath, recorded TransformInputObservation) bool {
  if len(recorded.NativePredicates) != 0 {
    return false
  }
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

func hostInputIsCurrent(input string, hashes, realpaths map[string]*string) bool {
  hash, proven := hashes[input]
  if !proven {
    return false
  }
  content, err := os.ReadFile(input)
  if err != nil {
    return hash == nil && os.IsNotExist(err)
  }
  digest := sha256.Sum256(content)
  if hash == nil || *hash != hex.EncodeToString(digest[:]) {
    return false
  }
  realpath, proven := realpaths[input]
  if !proven || realpath == nil {
    return false
  }
  resolved, err := filepath.EvalSymlinks(input)
  return err == nil && filepath.Clean(resolved) == filepath.Clean(*realpath)
}
