package strip

import (
  "crypto/sha256"
  "errors"
  "fmt"
  "io/fs"
  "os"
  "path/filepath"
  "sync"
  "syscall"
)

// configEvaluations keeps what the executable configs of this process evaluated
// to. A resident host loads the config again for every edit, and an evaluation
// is a whole process, so a value stands for as long as every input it was made
// from answers as it did (samchon/ttsc#2442).
//
// One entry per config file, resolution root and working directory is kept, and
// a new evaluation replaces it. What the inputs cannot show, such as a file the
// config reads itself, is seen when the host starts again. The environment
// needs no comparison, because a host keeps the one it was started with.
type configEvaluations struct {
  mu      sync.Mutex
  entries map[configEvaluationKey]stripLoadedConfig
}

type configEvaluationKey struct {
  location       string
  resolutionRoot string
  // cwd is where the loader process starts, which a config can ask for. A host
  // that serves several projects changes it between them.
  cwd string
}

// sharedConfigEvaluations belongs to the process, as its hooks have no owner
// that outlives one Program.
var sharedConfigEvaluations = &configEvaluations{}

// evaluate returns the kept value of a config while it is current, and else
// what load returns. A nil receiver keeps nothing.
//
// A failure, an incomplete observation and an input that moved during the
// evaluation prove nothing, so such an answer is given once and not kept.
func (e *configEvaluations) evaluate(location, resolutionRoot string, load func() (stripLoadedConfig, error)) (stripLoadedConfig, error) {
  if e == nil {
    return load()
  }
  cwd, err := os.Getwd()
  if err != nil {
    return load()
  }
  key := configEvaluationKey{location: location, resolutionRoot: resolutionRoot, cwd: cwd}
  e.mu.Lock()
  defer e.mu.Unlock()
  if kept, found := e.entries[key]; found && kept.current() {
    return kept, nil
  }
  delete(e.entries, key)
  loaded, err := load()
  if err == nil && loaded.proven() {
    if e.entries == nil {
      e.entries = map[configEvaluationKey]stripLoadedConfig{}
    }
    e.entries[key] = loaded
  }
  return loaded, err
}

// proven reports that every input of the evaluation was observed with its state.
func (c stripLoadedConfig) proven() bool {
  if !c.complete || len(c.inputs) == 0 {
    return false
  }
  for _, input := range c.inputs {
    hash, hashed := c.hashes[input]
    realpath, resolved := c.realpaths[input]
    if !hashed || !resolved || (hash == nil) != (realpath == nil) {
      return false
    }
  }
  return true
}

// current reports that every input still has the state the evaluation saw.
func (c stripLoadedConfig) current() bool {
  for _, input := range c.inputs {
    if !stripInputIsCurrent(input, c.hashes[input], c.realpaths[input]) {
      return false
    }
  }
  return true
}

// stripInputIsCurrent compares one path with its observation: absent, or a file
// or directory of that digest at that physical path.
func stripInputIsCurrent(input string, hash, realpath *string) bool {
  if hash == nil || realpath == nil {
    // A link without a target is not absent: Lstat still finds it.
    _, err := os.Lstat(input)
    return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
  }
  stat, err := os.Stat(input)
  if err != nil {
    return false
  }
  // The recorder gives every directory one digest, whatever it holds.
  body := []byte("ttsc:host-input:directory\x00")
  if !stat.IsDir() {
    if !stat.Mode().IsRegular() {
      return false
    }
    if body, err = os.ReadFile(input); err != nil {
      return false
    }
  }
  if fmt.Sprintf("%x", sha256.Sum256(body)) != *hash {
    return false
  }
  physical := stripPhysicalHostInput(input)
  return physical != nil && *physical == filepath.Clean(*realpath)
}
