package driver

import (
  "crypto/sha256"
  "encoding/base64"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "syscall"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestHostInputReplayKinds verifies that replay respects the kind and
// physical identity observed by each host input producer (#3395).
//
//  1. Change a missing child below a file into a real file.
//  2. Distinguish a dangling link from a missing target and an empty
//     device from a regular file on POSIX.
//  3. Report a byte path through a text link and retarget it to equal bytes.
//
// @evidence contracts/testing.md#behavioral-verification The plugin context, preamble replay and config evaluation use actual entries and native links.
// @evidence contracts/testing.md#independent-expectations Authored targets and the recorder's base64url format determine the expected identity. Discovery follows links while config absence concerns the entry.
// @evidence contracts/testing.md#distinguishing-cases An empty regular file and a device give the same bytes. Two distinct physical targets differ by a single non-UTF-8 byte.
// @evidence contracts/testing.md#execution-ownership This Go unit uses a temporary tree and the POSIX null device. It launches no host.
func TestHostInputReplayKinds(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  check := func(name string, hash, target *string, host, config bool, reason string) {
    t.Helper()
    program := &Program{plugins: linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}}
    ctx := program.plugins.contextAt(0, PluginEntry{})
    ctx.ReportHostInputHash(name, hash)
    ctx.ReportHostInputRealpath(name, target)
    entry := configevaluations.Evaluation{
      Complete: true, Inputs: []string{name},
      Hashes:    map[string]*string{name: hash},
      Realpaths: map[string]*string{name: target},
    }
    if got := program.PreambleIsCurrent(); got != host {
      t.Errorf("preamble %s", reason)
    }
    if got := entry.Current(); got != config {
      t.Errorf("config %s", reason)
    }
  }
  parent := filepath.Join(root, "base")
  child := filepath.Join(parent, "package.json")
  if err := os.WriteFile(parent, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  check(child, nil, nil, true, true, "rejected a missing child of a file")
  if err := os.Remove(parent); err != nil {
    t.Fatal(err)
  }
  if err := os.Mkdir(parent, 0o700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(child, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  check(child, nil, nil, false, false, "missed a newly created child")
  empty := fmt.Sprintf("%x", sha256.Sum256(nil))
  check(child, &empty, &child, true, true, "rejected an empty regular file")
  if runtime.GOOS == "windows" {
    return
  }
  link := filepath.Join(root, "link")
  point := func(target string) {
    t.Helper()
    if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    if err := os.Symlink(target, link); err != nil {
      t.Fatal(err)
    }
  }
  point(filepath.Join(root, "absent"))
  check(link, nil, nil, true, false, "misclassified a dangling link")
  device, err := filepath.EvalSymlinks(os.DevNull)
  if err != nil {
    t.Fatal(err)
  }
  point(device)
  check(link, &empty, &device, false, false, "accepted a device as an empty file")

  first, second := filepath.Join(root, "a\xff"), filepath.Join(root, "a\xfe")
  for _, name := range []string{first, second} {
    if err := os.WriteFile(name, nil, 0o600); err != nil {
      if errors.Is(err, syscall.EILSEQ) || errors.Is(err, syscall.EINVAL) {
        t.Logf("filesystem refused a non-UTF-8 name: %v", err)
        return
      }
      t.Fatal(err)
    }
  }
  point(first)
  encoded := "/\x00ttsc-raw/" + base64.RawURLEncoding.EncodeToString([]byte(first))
  check(link, &empty, &encoded, true, true, "rejected a recorded byte path")
  program := &Program{plugins: linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}}
  ctx := program.plugins.contextAt(0, PluginEntry{})
  ctx.ReportHostInputHash(link, &empty)
  ctx.ReportHostInputRealpath(link, &first)
  if got := program.PluginHostInputRealpaths()[link]; got == nil || *got != encoded {
    t.Error("the native target lost its byte witness")
  }
  ctx.ReportHostInputRealpath(link, &encoded)
  if !program.PreambleIsCurrent() || !program.PreambleReads(first) {
    t.Error("the native and recorded targets disagreed")
  }
  point(second)
  check(link, &empty, &encoded, false, false, "kept a retargeted byte path")
}
