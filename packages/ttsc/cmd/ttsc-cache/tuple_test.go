package main

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "io"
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
// @evidence contracts/testing.md#execution-ownership The test writes one small file and starts no process.
func TestReadGoTuple(t *testing.T) {
  goBinary := filepath.Join(t.TempDir(), "go")
  if err := os.WriteFile(goBinary, []byte("go executable"), 0600); err != nil {
    t.Fatal(err)
  }
  var requests []string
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
      requests = append(requests, strings.Join(arguments, " "))
      if arguments[0] == "env" {
        if answer, found := changed["raw"]; found {
          return []byte(answer), nil
        }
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
  expected := []string{
    "env -json GOVERSION GOOS GOARCH GOAMD64 GOARM GOARM64 GO386 GOMIPS GOMIPS64 GOPPC64 GORISCV64 GOWASM CGO_ENABLED GOEXPERIMENT GOFLAGS",
    "tool asm -V=full", "tool cgo -V=full", "tool compile -V=full", "tool cover -V=full", "tool link -V=full", "tool vet -V=full",
  }
  if strings.Join(requests, "\n") != strings.Join(expected, "\n") {
    t.Fatalf("Go was asked:\n%s", strings.Join(requests, "\n"))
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
    "no version":  {"GOVERSION": ""},
    "no system":   {"GOOS": ""},
    "target":      {"GOARCH": ""},
    "malformed":   {"raw": "{"},
    "empty":       {"raw": ""},
    "a list":      {"raw": "[]"},
  } {
    if _, err := read(changed, "link version", nil); err == nil {
      t.Errorf("%s was admitted", name)
    }
  }
  if _, err := read(nil, "", errors.New("tool is missing")); err == nil {
    t.Error("a missing tool was admitted")
  }
  if _, err := readGoTupleFrom("go", nil); err == nil || !strings.Contains(err.Error(), "absolute") {
    t.Errorf("a relative executable was refused with %v", err)
  }
  if err := os.Truncate(goBinary, 256<<20+1); err != nil {
    t.Fatal(err)
  }
  if _, err := read(nil, "link version", nil); err == nil || !strings.Contains(err.Error(), "too large") {
    t.Errorf("an oversized executable was refused with %v", err)
  }
}

// TestBoundedBufferHoldsItsLimitInACopy verifies the limit of a probe's output
// through the copy that a process's stream takes.
//
//  1. Copy texts below, at and above the limit from a source that only reads.
//  2. Require what fits unchanged, and a refusal for the rest.
//
// @evidence contracts/testing.md#behavioral-verification io.Copy, which os/exec uses for a stream, writes to the production buffer.
// @evidence contracts/testing.md#independent-expectations The limit and the lengths of the texts are literals.
// @evidence contracts/testing.md#distinguishing-cases One byte divides the accepted text from the refused one; the long text exceeds one chunk of the copy.
// @evidence contracts/testing.md#execution-ownership The test holds its bytes in memory and starts no process.
func TestBoundedBufferHoldsItsLimitInACopy(t *testing.T) {
  for _, length := range []int{0, 15, 16, 17, 100_000} {
    text := strings.Repeat("a", length)
    bounded := boundedBuffer{limit: 16}
    _, err := io.Copy(&bounded, struct{ io.Reader }{strings.NewReader(text)})
    if length <= 16 {
      if err != nil || bounded.buffer.String() != text {
        t.Errorf("%d bytes became %q with %v", length, bounded.buffer.String(), err)
      }
    } else if err == nil || bounded.buffer.Len() > 16 {
      t.Errorf("%d bytes left %d with %v", length, bounded.buffer.Len(), err)
    }
  }
}
