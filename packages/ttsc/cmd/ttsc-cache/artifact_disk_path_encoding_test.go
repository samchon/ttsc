package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "syscall"
  "testing"
)

// TestArtifactDiskPathEncoding verifies that JSON cannot redirect Go to a
// sibling of the store whose body the helper verified (#3340).
//
//  1. Put and get an empty output under a literal U+FFFD directory.
//  2. Compare both decoded paths with the actual file in that directory.
//  3. Where supported, reach a sibling named with byte 0xff through a text
//     link and require refusal before the helper advertises its commands.
//
// @evidence contracts/testing.md#behavioral-verification The helper processes framed requests and returns JSON through its command entry point.
// @evidence contracts/testing.md#independent-expectations The empty output ID follows from the literal input. File identity distinguishes siblings even when both contain the same bytes.
// @evidence contracts/testing.md#distinguishing-cases The valid replacement character must survive both responses. Only the linked physical parent of the second cache has invalid bytes.
// @evidence contracts/testing.md#execution-ownership This unit calls run in process with a private directory and byte buffers. Only the raw sibling case skips when the filesystem rejects 0xff or maps it to the existing U+FFFD directory.
func TestArtifactDiskPathEncoding(t *testing.T) {
  parent := t.TempDir()
  root := filepath.Join(parent, "\ufffd", "cache")
  sum := sha256.Sum256(nil)
  action := bytes.Repeat([]byte{1}, 32)
  var input, output bytes.Buffer
  encoder := json.NewEncoder(&input)
  for _, item := range []request{
    {ID: 1, Command: "put", ActionID: action, OutputID: sum[:]},
    {ID: 2, Command: "get", ActionID: action},
    {ID: 3, Command: "close"},
  } {
    if err := encoder.Encode(item); err != nil {
      t.Fatal(err)
    }
    input.WriteByte('\n')
  }
  if err := run([]string{"-root", root}, bytes.NewReader(input.Bytes()), &output); err != nil {
    t.Fatal(err)
  }
  body, err := os.Stat(filepath.Join(root, "overlay", "bodies", hex.EncodeToString(sum[:])))
  if err != nil {
    t.Fatal(err)
  }
  decoder := json.NewDecoder(&output)
  for id := int64(0); id <= 3; id++ {
    var reply response
    if err := decoder.Decode(&reply); err != nil || reply.ID != id || reply.Err != "" {
      t.Fatalf("response %d: %+v err=%v", id, reply, err)
    }
    if id == 1 || id == 2 {
      got, err := os.Stat(reply.DiskPath)
      if err != nil || !os.SameFile(got, body) {
        t.Fatalf("response %d returned another file: %q err=%v", id, reply.DiskPath, err)
      }
    }
  }
  t.Run("linked raw parent", func(t *testing.T) {
    raw := filepath.Join(parent, "\xff")
    if err := os.Mkdir(raw, 0700); err != nil {
      if errors.Is(err, syscall.EILSEQ) {
        t.Skipf("filesystem refused a non-UTF-8 name: %v", err)
      }
      if errors.Is(err, os.ErrExist) {
        // A UTF-16 lookup can turn the invalid byte into the literal U+FFFD.
        existing, rawErr := os.Stat(raw)
        replacement, textErr := os.Stat(filepath.Dir(root))
        if rawErr == nil && textErr == nil && os.SameFile(existing, replacement) {
          t.Skip("byte 0xff names the existing U+FFFD directory")
        }
      }
      t.Fatal(err)
    }
    alias := filepath.Join(parent, "alias")
    if err := os.Symlink(raw, alias); err != nil {
      t.Fatal(err)
    }
    output.Reset()
    err := run([]string{"-root", filepath.Join(alias, "cache")}, &input, &output)
    if err == nil || !strings.Contains(err.Error(), "UTF-8") || output.Len() != 0 {
      t.Fatalf("accepted a lossy DiskPath: err=%v replies=%s", err, output.Bytes())
    }
  })
}
