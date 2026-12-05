package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "sort"
  "strings"
)

// workspaceInputReader is the filesystem view workspace ownership consults.
type workspaceInputReader interface {
  ReadFile(name string) ([]byte, error)
  Stat(name string) (os.FileInfo, error)
}

// consultedWorkspaceInputs records what workspace ownership consulted, so a
// watch can observe every file whose change could move a delegation.
//
// Each absolute path maps to its observation when consulted: "sha256:<hex>" of
// the bytes read, the "file", "directory" or "other" kind of a stat, "missing",
// or "unavailable" for any other failure. A read outranks a stat of the same
// path. Reads go through the generation's project input reader when one exists,
// so a one-shot check keeps its cache observations.
//
// @evidence contracts/common.md#principled-implementation Observations come from the reads and stats ownership actually performed, with the read bytes hashed rather than file metadata.
// @evidence contracts/common.md#clear-and-simple-design One recorder serves the one-shot check and the resident check-serve, wrapping the optional generation reader.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Absence and other failures stay distinct observations; no path is assumed unchanged without a recorded result.
// @evidence contracts/common.md#meaningful-documentation The paragraph defines each observation spelling and the read-over-stat precedence.
// @evidence contracts/portability.md#os-neutral-implementation Native absolute paths key the map, and the kinds come from os.FileInfo on every OS.
// @evidence contracts/performance.md#efficient-algorithms Each consulted path costs one map write; a read additionally hashes the bytes ownership already loaded.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A recorder belongs to one ownership evaluation, and later ones record afresh.
// @evidence contracts/performance.md#bound-retention-and-release-resources The map holds one string per consulted path for the request and holds no file handle.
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

// snapshot returns a copy of the observations, or nil when none were made.
func (c *consultedWorkspaceInputs) snapshot() map[string]string {
  if c == nil || len(c.observed) == 0 {
    return nil
  }
  keys := make([]string, 0, len(c.observed))
  for key := range c.observed {
    keys = append(keys, key)
  }
  sort.Strings(keys)
  out := make(map[string]string, len(keys))
  for _, key := range keys {
    out[key] = c.observed[key]
  }
  return out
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
