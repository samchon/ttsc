package main

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestReadGoTuple verifies which Go environments may select published packs.
//
//  1. Answer the probe with a complete CGO=0 environment and six tool versions,
//     and require the tuple with the digest of the executable's bytes.
//  2. Change one answer at a time: flags, CGO, version, target and a tool.
//  3. Require a refusal for each, and another tool digest for another version.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production tuple decision with authored answers in place of the Go executable, and reads the returned tuple or refusal.
// @evidence contracts/testing.md#independent-expectations SHA-256 of literal executable bytes and the authored answers name every tuple field; published packs were recorded only by stock Go 1.26 and 1.27 with CGO=0 and no flags.
// @evidence contracts/testing.md#distinguishing-cases Each refused environment differs from the accepted one in one answer, so no other rule can refuse it.
// @evidence contracts/testing.md#execution-ownership The test writes one small file and starts no process; an E2E case reads the tuple of the shipped Go through the shipped helper.
func TestReadGoTuple(t *testing.T) {
  goBinary := filepath.Join(t.TempDir(), "go")
  if err := os.WriteFile(goBinary, []byte("go executable"), 0600); err != nil {
    t.Fatal(err)
  }
  read := func(changed map[string]string, tool string, toolErr error) (string, error) {
    values := map[string]string{
      "GOVERSION": "go1.27.3", "GOOS": "linux", "GOARCH": "amd64", "GOAMD64": "v1",
      "GOARM64": "", "CGO_ENABLED": "0", "GOEXPERIMENT": "", "GOFLAGS": "",
    }
    for name, value := range changed {
      values[name] = value
    }
    tuple, err := readGoTupleFrom(goBinary, func(binary string, arguments ...string) ([]byte, error) {
      if binary != goBinary {
        t.Fatalf("probe ran %s", binary)
      }
      if arguments[0] == "env" {
        return json.Marshal(values)
      }
      if arguments[1] == "link" {
        return []byte(tool), toolErr
      }
      return []byte(arguments[1] + " version"), nil
    })
    if err != nil {
      return "", err
    }
    digest := sha256.Sum256([]byte("go executable"))
    if tuple.GoToolSHA256 != hex.EncodeToString(digest[:]) || tuple.GoVersion != "go1.27.3" ||
      tuple.GOOS != "linux" || tuple.GOARCH != "amd64" || tuple.CGOEnabled != "0" ||
      len(tuple.Architecture) != 1 || tuple.Architecture["GOAMD64"] != "v1" ||
      strings.Join(tuple.BuildFlags, " ") != "-trimpath" {
      t.Fatalf("tuple differs from the answers: %+v", tuple)
    }
    return tuple.ToolIDsSHA256, nil
  }
  first, err := read(nil, "link version", nil)
  if err != nil {
    t.Fatal(err)
  }
  if second, err := read(nil, "another version", nil); err != nil || first == second {
    t.Fatalf("another tool kept the tool identity: %s %v", second, err)
  }
  for name, changed := range map[string]map[string]string{
    "flags":       {"GOFLAGS": "-tags=foreign"},
    "cgo":         {"CGO_ENABLED": "1"},
    "older":       {"GOVERSION": "go1.25.9"},
    "newer":       {"GOVERSION": "go1.28.0"},
    "development": {"GOVERSION": "devel go1.27-abcdef"},
    "target":      {"GOARCH": ""},
  } {
    if _, err := read(changed, "link version", nil); err == nil {
      t.Errorf("%s was admitted", name)
    }
  }
  if _, err := read(nil, "", errors.New("tool is missing")); err == nil {
    t.Error("a missing tool was admitted")
  }
}
