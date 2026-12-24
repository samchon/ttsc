//go:build linux || darwin

package lspserver

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "testing"

  "golang.org/x/sys/unix"
)

// TestLSPReloadFileFingerprintIgnoresFIFOContent verifies that selection
// fingerprints do not need a writer for a named pipe reached through a link.
//
//  1. Create a real pipe and a link to it without opening a writer.
//  2. Fingerprint the link and require the link-target and missing-content frame.
//  3. Put a pipe into a plugin source directory and require its selection to stay.
//
// @evidence contracts/testing.md#behavioral-verification The production fingerprint returns without a FIFO peer and retains the observed link target.
// @evidence contracts/testing.md#independent-expectations A literal frame includes the authored absolute target and missing marker, hashed independently of the production helper.
// @evidence contracts/testing.md#distinguishing-cases A symlink to a FIFO is distinct from a missing entry or a symlink reaching readable regular bytes. A read of the pipe never returns, and the limit of go test prints where it stands.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its named pipe and symlink, and starts no process.
func TestLSPReloadFileFingerprintIgnoresFIFOContent(t *testing.T) {
  root := t.TempDir()
  pipe := filepath.Join(root, "input.pipe")
  link := filepath.Join(root, "input-link")
  if err := unix.Mkfifo(pipe, 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(pipe, link); err != nil {
    t.Fatal(err)
  }
  expected := fmt.Sprintf("%x", sha256.Sum256([]byte("symlink\x00"+pipe+"\x00missing\x00")))
  if got := projectInputReloadFileDigest(link); got != expected {
    t.Fatalf("fingerprint = %q, want %q", got, expected)
  }

  sources := filepath.Join(root, "sources")
  if err := os.Mkdir(sources, 0o755); err != nil {
    t.Fatal(err)
  }
  selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{SourceFiles: map[string]map[string]string{sources: {}}})
  if err != nil {
    t.Fatal(err)
  }
  if err := unix.Mkfifo(filepath.Join(sources, "input.pipe"), 0o600); err != nil {
    t.Fatal(err)
  }
  if !selection.current() {
    t.Fatal("a pipe the build never reads ended the plugin selection")
  }
}
