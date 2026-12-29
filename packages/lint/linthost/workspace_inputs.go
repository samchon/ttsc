package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "sync"
  "syscall"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// consultedWorkspaceInputs records what workspace ownership consulted, so a
// watch can observe every file whose change could move a delegation.
//
// Each absolute path maps to its observation when consulted: "sha256:<hex>" of
// the bytes read, the "file", "directory" or "other" kind of a stat, "missing",
// or "unavailable" for any other failure. An alias stores its resolved path.
// A wildcard parent stores "entries:<hex>" over its target and direct children.
// A read outranks a stat of the same path. Reads use the generation's project
// input reader when one exists, so a one-shot check keeps its cache observations.
//
// Sibling configurations load concurrently, so observations are locked.
type consultedWorkspaceInputs struct {
  next     *projectInputReader
  mu       sync.Mutex
  observed map[string]string
  // ownership holds what the retained ownership index consulted, in this check
  // or an earlier one it still stands for.
  ownership *consultedWorkspaceInputs
  // configs holds what this check found for the inputs of the lint configs.
  configs configProofs
  // stats counts the paths whose kind was asked of the filesystem.
  stats int
}

func newConsultedWorkspaceInputs(next *projectInputReader) *consultedWorkspaceInputs {
  return &consultedWorkspaceInputs{next: next, observed: map[string]string{}}
}

func (c *consultedWorkspaceInputs) ReadFile(name string) ([]byte, error) {
  var data []byte
  var err error
  if c.next != nil {
    data, err = c.next.ReadFile(name)
  } else {
    data, err = os.ReadFile(name)
  }
  observation := workspaceInputFailure(err)
  if err == nil {
    sum := sha256.Sum256(data)
    observation = "sha256:" + hex.EncodeToString(sum[:])
  }
  c.record(name, observation, true)
  return data, err
}

func (c *consultedWorkspaceInputs) Stat(name string) (os.FileInfo, error) {
  var info os.FileInfo
  var err error
  if c.next != nil {
    info, err = c.next.Stat(name)
  } else {
    info, err = os.Stat(name)
  }
  observation := workspaceInputFailure(err)
  if err == nil {
    switch {
    case info.IsDir():
      observation = "directory"
    case info.Mode().IsRegular():
      observation = "file"
    default:
      observation = "other"
    }
  }
  c.mu.Lock()
  c.stats++
  c.mu.Unlock()
  c.record(name, observation, false)
  return info, err
}

func (c *consultedWorkspaceInputs) record(name string, observation string, read bool) {
  c.recordWithPhysical(name, observation, read, "")
}

func (c *consultedWorkspaceInputs) recordWithPhysical(name, observation string, read bool, physical string) {
  absolute, err := filepath.Abs(name)
  if err != nil {
    return
  }
  key := filepath.Clean(absolute)
  if read && physical == "" && strings.HasPrefix(observation, "sha256:") {
    physical = pathidentity.Location(key)
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if !read && (strings.HasPrefix(c.observed[key], "sha256:") || strings.HasPrefix(c.observed[key], "entries:")) {
    return
  }
  c.observed[key] = observation
  if read && strings.HasPrefix(observation, "sha256:") {
    if physical != key {
      existing := c.observed[physical]
      if !strings.HasPrefix(existing, "entries:") && !strings.HasPrefix(existing, "realpath:") {
        c.observed[physical] = observation
      }
    }
  }
}

// recordAlias gives the watch and the native input proof the same realpath
// witness from membership discovery. A later filesystem lookup could observe
// a different target from the one that decided ownership.
func (c *consultedWorkspaceInputs) recordAlias(name, physical string) {
  if c.next != nil {
    c.next.observe(name, inputledger.Observation{Realpath: &inputledger.Realpath{OK: true, Path: physical}})
  }
  c.record(name, "realpath:"+physical, false)
}

// snapshot transfers the completed check's observations, with those of the
// ownership index it used, to its response and its input proof.
func (c *consultedWorkspaceInputs) snapshot() map[string]string {
  if c == nil {
    return nil
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if c.ownership != nil {
    if c.next != nil {
      c.next.mergeFrom(c.ownership.next)
    }
    for name, observation := range c.ownership.observed {
      if !strings.HasPrefix(c.observed[name], "sha256:") || strings.HasPrefix(observation, "entries:") {
        c.observed[name] = observation
      }
    }
  }
  if len(c.observed) == 0 {
    return nil
  }
  return c.observed
}

// unreadWorkspaceFile is a file that the system refused while the owner of a
// source was looked up. The lookup went on as if the file were missing.
type unreadWorkspaceFile struct {
  folder string
  err    error
  // owner is the sibling config that the source went to, or "" for none. A
  // source without one is linted by the consumer unless it is skipped.
  owner   string
  skipped bool
}

func workspaceInputFailure(err error) string {
  if err == nil {
    return ""
  }
  if absentInput(err) {
    return "missing"
  }
  return "unavailable"
}

// absentInput reports a failure that proves nothing stands at a path. A path
// below a regular file fails with ENOTDIR on POSIX, where Windows says that the
// path was not found. ttsc's own observers read both as missing.
func absentInput(err error) bool {
  return errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
}
