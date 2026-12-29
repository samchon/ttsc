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
//
// @evidence contracts/testing.md#behavioral-verification Calls writeFacadesTo and discoverBridges directly on temp-directory error fixtures.
// @evidence contracts/testing.md#independent-expectations Creating nested output beneath a regular file and walking a missing bridge root must return non-nil filesystem errors.
// @evidence contracts/testing.md#distinguishing-cases Separates output-directory creation failure from bridge-root walk failure.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by tools/gen_facade using t.TempDir without invoking go packages.Load.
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
