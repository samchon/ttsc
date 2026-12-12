package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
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
type consultedWorkspaceInputs struct {
  next     *projectInputReader
  observed map[string]string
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
  if !read && (strings.HasPrefix(c.observed[key], "sha256:") || strings.HasPrefix(c.observed[key], "entries:")) {
    return
  }
  c.observed[key] = observation
  if read && strings.HasPrefix(observation, "sha256:") {
    if physical == "" {
      physical = realProjectPath(key)
    }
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
    c.next.observe(name, observedInput{proof: transformInputObservation{
      Realpath: &transformInputRealpathObservation{OK: true, Path: physical},
    }})
  }
  c.record(name, "realpath:"+physical, false)
}

// snapshot transfers the completed check's observations to its response.
func (c *consultedWorkspaceInputs) snapshot() map[string]string {
  if c == nil || len(c.observed) == 0 {
    return nil
  }
  return c.observed
}

func workspaceInputFailure(err error) string {
  if err == nil {
    return ""
  }
  if os.IsNotExist(err) {
    return "missing"
  }
  return "unavailable"
}
