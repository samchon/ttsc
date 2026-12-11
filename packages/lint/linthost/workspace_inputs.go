package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "maps"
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
  absolute, err := filepath.Abs(name)
  if err != nil {
    return
  }
  key := filepath.Clean(absolute)
  if !read && strings.HasPrefix(c.observed[key], "sha256:") {
    return
  }
  c.observed[key] = observation
}

// recordAlias keeps the identity the membership scan used. Stat also records
// the alias in the native generation's regular input proof.
func (c *consultedWorkspaceInputs) recordAlias(name, physical string) {
  c.Stat(name)
  c.record(name, "realpath:"+physical, false)
}

// snapshot returns a copy of the observations, or nil when none were made.
func (c *consultedWorkspaceInputs) snapshot() map[string]string {
  if c == nil || len(c.observed) == 0 {
    return nil
  }
  return maps.Clone(c.observed)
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
