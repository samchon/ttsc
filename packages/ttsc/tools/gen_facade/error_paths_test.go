package main

import (
  "bytes"
  "os"
  "path/filepath"
  "testing"
)

// TestGenFacadeDiscoveryAndWriteErrors verifies that writeFacadesTo and
// discoverBridges surface filesystem errors cleanly instead of silently
// skipping missing roots or unwritable destinations.
//
//  1. Pass a destination path beneath a regular file to writeFacadesTo and
//     assert an error is returned.
//  2. Pass a nonexistent root directory to discoverBridges and assert an error
//     is returned.
func TestGenFacadeDiscoveryAndWriteErrors(t *testing.T) {
  dir := t.TempDir()
  blocker := filepath.Join(dir, "blocker")
  if err := os.WriteFile(blocker, []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  var stdout bytes.Buffer
  err := writeFacadesTo([]facadeOutput{{
    path:   filepath.Join(blocker, "nested", "facade_gen.go"),
    source: []byte("package x\n"),
  }}, &stdout)
  if err == nil {
    t.Error("writeFacadesTo under regular file parent = nil, want error")
  }
  if _, err := discoverBridges(filepath.Join(dir, "no-such-bridge-root")); err == nil {
    t.Error("discoverBridges(missing root) = nil, want error")
  }
}
