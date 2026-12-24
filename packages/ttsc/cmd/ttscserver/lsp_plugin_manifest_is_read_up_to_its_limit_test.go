package main

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestLSPPluginManifestIsReadUpToItsLimit verifies a manifest of exactly the
// allowed size is read whole and one byte more is refused.
//
// The server holds the manifest in memory, so a file of any size must not be
// able to take what it likes, and the largest allowed one must still work.
//
//  1. Read a manifest under a limit of its own size.
//  2. Read it under one byte less, and require a refusal that names the source and
//     the limit.
//
// @evidence contracts/testing.md#behavioral-verification The production reader reads a real file under two limits.
// @evidence contracts/testing.md#independent-expectations The limit is the authored manifest's own length.
// @evidence contracts/testing.md#distinguishing-cases The two limits stand on both sides of the boundary. Which manifest the command reads is the case of TestRunLSPUsesNativePluginManifestSource.
// @evidence contracts/testing.md#execution-ownership In-process Go unit over one file in the test's own directory.
func TestLSPPluginManifestIsReadUpToItsLimit(t *testing.T) {
  const manifest = `{"plugins":[],"lspPlugins":[]}`
  const size = int64(len(manifest))
  location := filepath.Join(t.TempDir(), "plugins.json")
  if err := os.WriteFile(location, []byte(manifest), 0o600); err != nil {
    t.Fatal(err)
  }
  if body, err := readLSPPluginManifestFile("source", location, size); err != nil || body != manifest {
    t.Fatalf("a manifest at the limit was refused: %q %v", body, err)
  }
  if body, err := readLSPPluginManifestFile("source", location, size-1); err == nil || body != "" ||
    err.Error() != fmt.Sprintf("source exceeds %d bytes", size-1) {
    t.Fatalf("a manifest past the limit was read: %q %v", body, err)
  }
}
