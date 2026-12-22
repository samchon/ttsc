package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"
)

// TestHostInputReplayAcceptsOnlyTheRecordedState verifies a resident Program is
// kept only while every plugin input still has the content, the physical path
// and the presence it was recorded with.
//
// A replay that accepts an unproven or changed input serves output a new load
// would not produce, so everything but the exact recorded state must load.
//
//  1. Accept a file with its recorded digest and physical path, a directory
//     recorded as one, and a missing file recorded as missing.
//  2. Refuse each state that differs from its record in one fact.
//
// @evidence contracts/testing.md#behavioral-verification Asks the replay about real files and asserts keep or load for each recorded state.
// @evidence contracts/testing.md#independent-expectations The digest is hashed from the authored text and the physical path comes from the native resolver.
// @evidence contracts/testing.md#distinguishing-cases Unrecorded, changed, appeared, disappeared, unreadable and physically moved inputs each differ from an accepted record in one fact.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary directory; it starts no process.
func TestHostInputReplayAcceptsOnlyTheRecordedState(t *testing.T) {
  root := t.TempDir()
  file, missing := filepath.Join(root, "input.txt"), filepath.Join(root, "missing.txt")
  if err := os.WriteFile(file, []byte("input"), 0o600); err != nil {
    t.Fatal(err)
  }
  physical, err := filepath.EvalSymlinks(file)
  if err != nil {
    t.Fatal(err)
  }
  digest := func(text string) *string {
    sum := sha256.Sum256([]byte(text))
    value := hex.EncodeToString(sum[:])
    return &value
  }
  physicalRoot, directory := filepath.Dir(physical), observedDirectoryDigest
  elsewhere := filepath.Join(physicalRoot, "other.txt")
  type record = map[string]*string
  for _, input := range []struct {
    name      string
    file      string
    hashes    record
    realpaths record
    want      bool
  }{
    {"unchanged", file, record{file: digest("input")}, record{file: &physical}, true},
    {"still missing", missing, record{missing: nil}, record{missing: nil}, true},
    {"no recorded content", file, record{}, record{file: &physical}, false},
    {"changed", file, record{file: digest("before")}, record{file: &physical}, false},
    {"appeared", file, record{file: nil}, record{file: nil}, false},
    {"disappeared", missing, record{missing: digest("input")}, record{missing: &elsewhere}, false},
    {"unreadable, recorded as missing", root, record{root: nil}, record{root: nil}, false},
    {"still a directory", root, record{root: &directory}, record{root: &physicalRoot}, true},
    {"a directory moved", root, record{root: &directory}, record{root: &elsewhere}, false},
    {"a directory became a file", file, record{file: &directory}, record{file: &physical}, false},
    {"a file became a directory", root, record{root: digest("input")}, record{root: &physicalRoot}, false},
    {"a directory disappeared", missing, record{missing: &directory}, record{missing: &elsewhere}, false},
    {"no recorded physical path", file, record{file: digest("input")}, record{}, false},
    {"recorded without a physical path", file, record{file: digest("input")}, record{file: nil}, false},
    {"physically moved", file, record{file: digest("input")}, record{file: &elsewhere}, false},
  } {
    if got := hostInputIsCurrent(input.file, input.hashes, input.realpaths); got != input.want {
      t.Errorf("%s: current=%v, want %v", input.name, got, input.want)
    }
  }
  if (*Program)(nil).InputsAreCurrent(DefaultFS()) || (&Program{}).InputsAreCurrent(DefaultFS()) {
    t.Error("a Program without observations was kept")
  }
}
